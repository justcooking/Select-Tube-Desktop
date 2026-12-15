package com.selecttube.extractor;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import okhttp3.OkHttpClient;
import okhttp3.ResponseBody;
import org.schabi.newpipe.extractor.Image;
import org.schabi.newpipe.extractor.InfoItem;
import org.schabi.newpipe.extractor.ListExtractor;
import org.schabi.newpipe.extractor.MediaFormat;
import org.schabi.newpipe.extractor.NewPipe;
import org.schabi.newpipe.extractor.ServiceList;
import org.schabi.newpipe.extractor.StreamingService;
import org.schabi.newpipe.extractor.channel.ChannelExtractor;
import org.schabi.newpipe.extractor.channel.ChannelInfoItem;
import org.schabi.newpipe.extractor.localization.DateWrapper;
import org.schabi.newpipe.extractor.localization.Localization;
import org.schabi.newpipe.extractor.playlist.PlaylistExtractor;
import org.schabi.newpipe.extractor.search.SearchExtractor;
import org.schabi.newpipe.extractor.services.youtube.ItagItem;
import org.schabi.newpipe.extractor.stream.AudioStream;
import org.schabi.newpipe.extractor.stream.DeliveryMethod;
import org.schabi.newpipe.extractor.stream.Description;
import org.schabi.newpipe.extractor.stream.StreamInfo;
import org.schabi.newpipe.extractor.stream.StreamInfoItem;
import org.schabi.newpipe.extractor.stream.StreamSegment;
import org.schabi.newpipe.extractor.stream.VideoStream;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Local NewPipeExtractor + Chunked Stream/Image Proxy sidecar for SelectTube Desktop.
 */
public final class Main {
    private static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();
    private static final long CHUNK_SIZE = 1024L * 1024L; // 1 MB chunks (matches Android YoutubeChunkedDataSource)
    private static final long OPEN_RANGE_WINDOW = 2L * 1024L * 1024L; // 2 MB window for open-ended Range requests
    private static final Pattern RANGE_HEADER_PATTERN = Pattern.compile("bytes=(\\d+)-(\\d*)");
    private static final Pattern CLEN_QUERY_PATTERN = Pattern.compile("[?&]clen=(\\d+)");
    private static final Pattern RANGE_QUERY_PATTERN = Pattern.compile("([?&])range=[^&]*(&|$)");
    private static final Pattern HEIGHT_PATTERN = Pattern.compile("(\\d{3,4})p");
    private static final Pattern VIDEO_ID_PATTERN = Pattern.compile("(?:v=|/shorts/|youtu\\.be/|/embed/)([A-Za-z0-9_-]{11})");

    private static volatile int serverPort;

    private static final Map<String, CachedImage> IMAGE_CACHE = Collections.synchronizedMap(
            new LinkedHashMap<>(256, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, CachedImage> eldest) {
                    return size() > 200;
                }
            }
    );

    private record CachedImage(String contentType, byte[] bytes) {}

    public static void main(String[] args) throws Exception {
        int requestedPort = 0;
        for (int i = 0; i < args.length - 1; i++) {
            if ("--port".equals(args[i])) {
                requestedPort = Integer.parseInt(args[i + 1]);
            }
        }

        NewPipe.init(DownloaderImpl.getInstance(), Localization.DEFAULT);

        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", requestedPort), 64);
        serverPort = server.getAddress().getPort();
        server.setExecutor(Executors.newCachedThreadPool());

        server.createContext("/health", Main::handleHealth);
        server.createContext("/stream", Main::handleStream);
        server.createContext("/channel", Main::handleChannel);
        server.createContext("/search", Main::handleSearch);
        server.createContext("/playlist", Main::handlePlaylist);
        server.createContext("/proxy/stream", Main::handleProxyStream);
        server.createContext("/proxy/image", Main::handleProxyImage);

        server.start();

        // Exit cleanly if the parent Tauri process closes stdin or terminates
        Thread watchdog = new Thread(() -> {
            try {
                while (System.in.read() != -1) {
                    // wait for parent EOF
                }
            } catch (IOException ignored) {
            } finally {
                server.stop(0);
                System.exit(0);
            }
        }, "parent-stdin-watchdog");
        watchdog.setDaemon(true);
        watchdog.start();

        System.out.println("READY_PORT=" + serverPort);
        System.out.flush();
    }

    // ── /health ──────────────────────────────────────────────────────────────

    private static void handleHealth(HttpExchange ex) throws IOException {
        if (handleCorsPreflight(ex)) return;
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("ok", true);
        payload.put("extractor", "NewPipeExtractor");
        payload.put("version", "v0.27.1");
        payload.put("port", serverPort);
        sendJson(ex, 200, payload);
    }

    // ── /channel?input=... ───────────────────────────────────────────────────

    private static void handleChannel(HttpExchange ex) throws IOException {
        if (handleCorsPreflight(ex)) return;
        try {
            String input = getQueryParam(ex.getRequestURI(), "input");
            if (input == null || input.isBlank()) {
                sendError(ex, 400, "Missing input parameter");
                return;
            }
            Map<String, Object> resolved = resolveChannel(input.trim());
            sendJson(ex, 200, resolved);
        } catch (Exception e) {
            sendError(ex, 500, safeMessage(e));
        }
    }

    private static Map<String, Object> resolveChannel(String trimmed) throws Exception {
        StreamingService yt = ServiceList.YouTube;
        String url = normalizeToChannelUrl(trimmed);

        try {
            ChannelExtractor extractor = yt.getChannelExtractor(url);
            extractor.fetchPage();

            String id = extractor.getId();
            if (id == null || id.isBlank()) {
                try {
                    id = yt.getChannelLHFactory().fromUrl(url).getId();
                } catch (Exception ignored) {
                    id = "";
                }
            }
            String name = extractor.getName();
            if (name == null || name.isBlank()) {
                throw new IOException("Empty channel name");
            }

            String avatarUrl = pickBestImageUrl(extractor.getAvatars());
            String handle = extractHandle(trimmed, extractor.getUrl());

            Map<String, Object> out = new LinkedHashMap<>();
            out.put("channelId", id);
            out.put("name", name);
            out.put("handle", handle);
            out.put("thumbnailUrl", avatarUrl);
            return out;
        } catch (Exception directErr) {
            if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://") && !trimmed.startsWith("UC")) {
                List<Map<String, Object>> results = searchChannelsInternal(trimmed);
                if (!results.isEmpty()) {
                    return results.get(0);
                }
            }
            throw directErr;
        }
    }

    // ── /search?q=... ────────────────────────────────────────────────────────

    private static void handleSearch(HttpExchange ex) throws IOException {
        if (handleCorsPreflight(ex)) return;
        try {
            String q = getQueryParam(ex.getRequestURI(), "q");
            if (q == null || q.isBlank()) {
                sendJson(ex, 200, Collections.emptyList());
                return;
            }
            sendJson(ex, 200, searchChannelsInternal(q.trim()));
        } catch (Exception e) {
            sendError(ex, 500, safeMessage(e));
        }
    }

    private static List<Map<String, Object>> searchChannelsInternal(String query) throws Exception {
        StreamingService yt = ServiceList.YouTube;
        SearchExtractor searchExtractor = yt.getSearchExtractor(
                query,
                Collections.singletonList("channels"),
                null
        );
        searchExtractor.fetchPage();
        ListExtractor.InfoItemsPage<InfoItem> page = searchExtractor.getInitialPage();
        List<Map<String, Object>> out = new ArrayList<>();
        if (page == null || page.getItems() == null) {
            return out;
        }

        for (InfoItem item : page.getItems()) {
            if (!(item instanceof ChannelInfoItem ch)) {
                continue;
            }
            if (out.size() >= 12) break;

            String chUrl = ch.getUrl() != null ? ch.getUrl() : "";
            String id = "";
            try {
                id = yt.getChannelLHFactory().fromUrl(chUrl).getId();
            } catch (Exception ignored) {
                id = extractChannelIdFromUrl(chUrl);
            }
            if (id == null || id.isBlank()) continue;

            String avatar = pickBestImageUrl(ch.getThumbnails());
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("channelId", id);
            row.put("name", ch.getName() != null ? ch.getName() : "Channel");
            row.put("handle", extractHandle(chUrl, chUrl));
            row.put("thumbnailUrl", avatar);
            out.add(row);
        }
        return out;
    }

    // ── /playlist?input=... ──────────────────────────────────────────────────

    private static void handlePlaylist(HttpExchange ex) throws IOException {
        if (handleCorsPreflight(ex)) return;
        try {
            String input = getQueryParam(ex.getRequestURI(), "input");
            if (input == null || input.isBlank()) {
                sendError(ex, 400, "Missing input parameter");
                return;
            }
            String url = normalizeToPlaylistUrl(input.trim());
            StreamingService yt = ServiceList.YouTube;
            PlaylistExtractor pe = yt.getPlaylistExtractor(url);
            pe.fetchPage();

            String playlistId = pe.getId();
            if (playlistId == null || playlistId.isBlank()) {
                playlistId = extractPlaylistId(url);
            }
            String name = pe.getName() != null && !pe.getName().isBlank() ? pe.getName() : "Curated Playlist";
            String uploaderName = pe.getUploaderName();
            if (uploaderName != null && uploaderName.isBlank()) uploaderName = null;

            List<Map<String, Object>> videos = new ArrayList<>();
            ListExtractor.InfoItemsPage<StreamInfoItem> page = pe.getInitialPage();
            if (page != null && page.getItems() != null) {
                for (StreamInfoItem item : page.getItems()) {
                    String vid = extractVideoId(item.getUrl());
                    if (vid == null || vid.isBlank()) continue;

                    String chName = item.getUploaderName();
                    if (chName == null || chName.isBlank()) {
                        chName = uploaderName != null ? uploaderName : "YouTube";
                    }
                    String chId = extractChannelIdFromUrl(item.getUploaderUrl());
                    String pubAt = "";
                    DateWrapper ud = item.getUploadDate();
                    if (ud != null && ud.offsetDateTime() != null) {
                        pubAt = ud.offsetDateTime().toString();
                    }
                    long dur = item.getDuration();

                    Map<String, Object> v = new LinkedHashMap<>();
                    v.put("videoId", vid);
                    v.put("title", item.getName() != null ? item.getName() : "Untitled");
                    v.put("channelName", chName);
                    v.put("channelId", chId != null ? chId : "");
                    v.put("thumbnailUrl", "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg");
                    v.put("publishedAt", pubAt);
                    v.put("durationSeconds", dur > 0 ? dur : null);
                    v.put("isShort", item.isShortFormContent());
                    videos.add(v);
                }
            }

            String thumb = pickBestImageUrl(pe.getThumbnails());
            if (thumb == null && !videos.isEmpty()) {
                thumb = (String) videos.get(0).get("thumbnailUrl");
            }

            Map<String, Object> out = new LinkedHashMap<>();
            out.put("playlistId", playlistId);
            out.put("name", name);
            out.put("channelName", uploaderName);
            out.put("thumbnailUrl", thumb);
            out.put("videos", videos);
            sendJson(ex, 200, out);
        } catch (Exception e) {
            sendError(ex, 500, safeMessage(e));
        }
    }

    // ── /stream?id=<videoId> ─────────────────────────────────────────────────

    private static void handleStream(HttpExchange ex) throws IOException {
        if (handleCorsPreflight(ex)) return;
        try {
            String videoId = getQueryParam(ex.getRequestURI(), "id");
            if (videoId == null || videoId.isBlank()) {
                sendError(ex, 400, "Missing id parameter");
                return;
            }
            videoId = videoId.trim();
            String watchUrl = "https://www.youtube.com/watch?v=" + videoId;
            StreamingService yt = ServiceList.YouTube;
            StreamInfo info = StreamInfo.getInfo(yt, watchUrl);

            // 1. Collect best M4A + best WebM audio tracks
            Map<String, Object> bestM4a = null;
            long bestM4aScore = -1;
            Map<String, Object> bestWebmAudio = null;
            long bestWebmAudioScore = -1;

            List<AudioStream> audioStreams = info.getAudioStreams();
            if (audioStreams != null) {
                for (AudioStream a : audioStreams) {
                    if (a.getDeliveryMethod() != DeliveryMethod.PROGRESSIVE_HTTP || !a.isUrl()) continue;
                    String rawUrl = a.getContent();
                    if (rawUrl == null || rawUrl.isBlank()) continue;
                    MediaFormat fmt = a.getFormat();
                    if (fmt == null) continue;
                    String mime = fmt.getMimeType();
                    boolean isM4a = "audio/mp4".equalsIgnoreCase(mime) || "m4a".equalsIgnoreCase(fmt.getSuffix());
                    boolean isWebm = "audio/webm".equalsIgnoreCase(mime) || "webm".equalsIgnoreCase(fmt.getSuffix());
                    if (!isM4a && !isWebm) continue;

                    ItagItem itag = a.getItagItem();
                    String codec = (itag != null && itag.getCodec() != null && !itag.getCodec().isBlank())
                            ? itag.getCodec()
                            : (isM4a ? "mp4a.40.2" : "opus");
                    long bitrate = (itag != null && itag.getBitrate() > 0)
                            ? itag.getBitrate()
                            : (a.getAverageBitrate() > 0 ? a.getAverageBitrate() * 1000L : 128000L);

                    Map<String, Long> initRange = buildRange(
                            itag != null ? itag.getInitStart() : -1,
                            itag != null ? itag.getInitEnd() : -1
                    );
                    Map<String, Long> indexRange = buildRange(
                            itag != null ? itag.getIndexStart() : -1,
                            itag != null ? itag.getIndexEnd() : -1
                    );
                    boolean hasDash = initRange != null && indexRange != null;
                    long score = (hasDash ? 1_000_000_000L : 0L) + bitrate;

                    Map<String, Object> track = new LinkedHashMap<>();
                    track.put("id", a.getId() != null && !a.getId().isBlank() ? a.getId() : (isM4a ? "140" : "251"));
                    track.put("url", toProxyStreamUrl(rawUrl));
                    track.put("mimeType", isM4a ? "audio/mp4" : "audio/webm");
                    track.put("codecs", codec);
                    track.put("bitrate", bitrate);
                    track.put("initRange", initRange);
                    track.put("indexRange", indexRange);

                    if (isM4a && score > bestM4aScore) {
                        bestM4aScore = score;
                        bestM4a = track;
                    } else if (isWebm && score > bestWebmAudioScore) {
                        bestWebmAudioScore = score;
                        bestWebmAudio = track;
                    }
                }
            }

            List<Map<String, Object>> audioTracks = new ArrayList<>();
            if (bestM4a != null) audioTracks.add(bestM4a);
            if (bestWebmAudio != null) audioTracks.add(bestWebmAudio);

            boolean hasDashAudio = audioTracks.stream()
                    .anyMatch(t -> t.get("initRange") != null && t.get("indexRange") != null);
            String bestAudioUrl = !audioTracks.isEmpty() ? (String) audioTracks.get(0).get("url") : null;

            // 2. Collect adaptive video-only + muxed streams, best option per height
            TreeMap<Integer, Map<String, Object>> byHeight = new TreeMap<>(Comparator.reverseOrder());

            List<VideoStream> muxed = info.getVideoStreams() != null ? info.getVideoStreams() : Collections.emptyList();
            List<VideoStream> videoOnly = info.getVideoOnlyStreams() != null ? info.getVideoOnlyStreams() : Collections.emptyList();

            addVideoStreams(byHeight, muxed, true, hasDashAudio, bestAudioUrl);
            addVideoStreams(byHeight, videoOnly, false, hasDashAudio, bestAudioUrl);

            List<Map<String, Object>> streams = new ArrayList<>(byHeight.values());
            if (streams.isEmpty()) {
                sendError(ex, 502, "No playable streams returned by NewPipeExtractor");
                return;
            }

            double durationSec = Math.max(0.0, info.getDuration());
            List<Map<String, Object>> chapters = new ArrayList<>();
            List<StreamSegment> segs = info.getStreamSegments();
            if (segs != null) {
                for (int i = 0; i < segs.size(); i++) {
                    StreamSegment seg = segs.get(i);
                    double start = seg.getStartTimeSeconds();
                    double end = (i + 1 < segs.size())
                            ? segs.get(i + 1).getStartTimeSeconds()
                            : durationSec;
                    Map<String, Object> ch = new LinkedHashMap<>();
                    ch.put("title", seg.getTitle() != null ? seg.getTitle() : "Chapter");
                    ch.put("startSeconds", start);
                    ch.put("endSeconds", Math.max(start, end));
                    chapters.add(ch);
                }
            }

            String thumb = pickBestImageUrl(info.getThumbnails());
            if (thumb == null) {
                thumb = "https://i.ytimg.com/vi/" + videoId + "/maxresdefault.jpg";
            }

            String uploadDate = null;
            DateWrapper ud = info.getUploadDate();
            if (ud != null && ud.offsetDateTime() != null) {
                uploadDate = ud.offsetDateTime().toLocalDate().toString();
            }

            String description = null;
            Description desc = info.getDescription();
            if (desc != null && desc.content() != null && !desc.content().isBlank()) {
                description = desc.content();
            }

            String channelId = extractChannelIdFromUrl(info.getUploaderUrl());
            if (channelId == null) channelId = "";

            Map<String, Object> out = new LinkedHashMap<>();
            out.put("videoId", videoId);
            out.put("title", info.getName() != null ? info.getName() : "Untitled");
            out.put("channelName", info.getUploaderName() != null ? info.getUploaderName() : "Unknown Channel");
            out.put("channelId", channelId);
            out.put("thumbnailUrl", thumb);
            out.put("durationSeconds", durationSec);
            out.put("uploadDate", uploadDate);
            out.put("description", description);
            out.put("chapters", chapters);
            out.put("streams", streams);
            out.put("audioTracks", audioTracks);

            sendJson(ex, 200, out);
        } catch (Exception e) {
            sendError(ex, 500, safeMessage(e));
        }
    }

    private static void addVideoStreams(
            TreeMap<Integer, Map<String, Object>> byHeight,
            List<VideoStream> list,
            boolean isMuxed,
            boolean hasDashAudio,
            String bestAudioUrl
    ) {
        for (VideoStream vs : list) {
            if (vs.getDeliveryMethod() != DeliveryMethod.PROGRESSIVE_HTTP || !vs.isUrl()) continue;
            String rawUrl = vs.getContent();
            if (rawUrl == null || rawUrl.isBlank()) continue;
            MediaFormat fmt = vs.getFormat();
            if (fmt == null) continue;
            String mime = fmt.getMimeType();
            String ext;
            if ("video/mp4".equalsIgnoreCase(mime) || "mp4".equalsIgnoreCase(fmt.getSuffix())) {
                ext = "mp4";
            } else if ("video/webm".equalsIgnoreCase(mime) || "webm".equalsIgnoreCase(fmt.getSuffix())) {
                ext = "webm";
            } else {
                continue;
            }

            ItagItem itag = vs.getItagItem();
            int height = vs.getHeight();
            if (height <= 0 && itag != null) height = itag.getHeight();
            if (height <= 0) height = parseHeight(vs.getResolution());
            if (height < 240 || height > 2160) continue;

            if (!isMuxed && bestAudioUrl == null) continue;

            int width = vs.getWidth();
            if (width <= 0 && itag != null) width = itag.getWidth();
            if (width <= 0) width = Math.round(height * 16f / 9f);

            int fps = vs.getFps();
            if (fps <= 0 && itag != null) fps = itag.getFps();
            if (fps <= 0) fps = 30;

            String codec = (itag != null && itag.getCodec() != null && !itag.getCodec().isBlank())
                    ? itag.getCodec()
                    : ("mp4".equals(ext) ? "avc1.640028" : "vp9");
            long bitrate = (itag != null && itag.getBitrate() > 0)
                    ? itag.getBitrate()
                    : (long) height * 2400L;

            Map<String, Long> initRange = null;
            Map<String, Long> indexRange = null;
            if (!isMuxed) {
                int initStart = vs.getInitStart() >= 0 ? vs.getInitStart() : (itag != null ? itag.getInitStart() : -1);
                int initEnd = vs.getInitEnd() > 0 ? vs.getInitEnd() : (itag != null ? itag.getInitEnd() : -1);
                int indexStart = vs.getIndexStart() >= 0 ? vs.getIndexStart() : (itag != null ? itag.getIndexStart() : -1);
                int indexEnd = vs.getIndexEnd() > 0 ? vs.getIndexEnd() : (itag != null ? itag.getIndexEnd() : -1);
                initRange = buildRange(initStart, initEnd);
                indexRange = buildRange(indexStart, indexEnd);
            }

            Map<String, Object> cand = new LinkedHashMap<>();
            cand.put("id", vs.getId() != null && !vs.getId().isBlank() ? vs.getId() : (ext + "_" + height));
            cand.put("label", height + "p" + (isMuxed ? "" : " HD"));
            cand.put("height", height);
            cand.put("width", width);
            cand.put("fps", fps);
            cand.put("bitrate", bitrate);
            cand.put("mimeType", "mp4".equals(ext) ? "video/mp4" : "video/webm");
            cand.put("codecs", codec);
            cand.put("initRange", initRange);
            cand.put("indexRange", indexRange);
            cand.put("videoUrl", toProxyStreamUrl(rawUrl));
            cand.put("audioUrl", isMuxed ? null : bestAudioUrl);
            cand.put("isMuxed", isMuxed);
            cand.put("ext", ext);

            Map<String, Object> existing = byHeight.get(height);
            if (existing == null || isBetterVideoCandidate(cand, existing, hasDashAudio)) {
                byHeight.put(height, cand);
            }
        }
    }

    private static boolean isBetterVideoCandidate(
            Map<String, Object> cand,
            Map<String, Object> existing,
            boolean hasDashAudio
    ) {
        boolean candMuxed = Boolean.TRUE.equals(cand.get("isMuxed"));
        boolean exMuxed = Boolean.TRUE.equals(existing.get("isMuxed"));
        boolean candDash = hasDashAudio && !candMuxed && cand.get("initRange") != null && cand.get("indexRange") != null;
        boolean exDash = hasDashAudio && !exMuxed && existing.get("initRange") != null && existing.get("indexRange") != null;

        if (candDash != exDash) return candDash;
        if (!candDash && candMuxed != exMuxed) return candMuxed;

        int candRank = codecRank((String) cand.get("codecs"));
        int exRank = codecRank((String) existing.get("codecs"));
        if (candRank != exRank) return candRank > exRank;

        int candFps = ((Number) cand.get("fps")).intValue();
        int exFps = ((Number) existing.get("fps")).intValue();
        return candFps > exFps;
    }

    private static int codecRank(String codecs) {
        if (codecs == null) return 0;
        String lower = codecs.toLowerCase(Locale.ROOT);
        if (lower.startsWith("avc1")) return 3;
        if (lower.startsWith("vp9") || lower.startsWith("vp09")) return 2;
        if (lower.startsWith("av01")) return 1;
        return 0;
    }

    // ── /proxy/stream?url=... (Chunked googlevideo proxy + CORS) ─────────────

    private static void handleProxyStream(HttpExchange ex) throws IOException {
        if (handleCorsPreflight(ex)) return;

        String rawUrl = getQueryParam(ex.getRequestURI(), "url");
        if (rawUrl == null || rawUrl.isBlank()) {
            sendError(ex, 400, "Missing url parameter");
            return;
        }
        if (!isAllowedMediaHost(rawUrl)) {
            sendError(ex, 403, "Disallowed proxy host");
            return;
        }

        String method = ex.getRequestMethod();
        String rangeHeader = ex.getRequestHeaders().getFirst("Range");
        long totalLen = parseClen(rawUrl);

        addCorsHeaders(ex.getResponseHeaders());
        ex.getResponseHeaders().set("Accept-Ranges", "bytes");

        if ("HEAD".equalsIgnoreCase(method)) {
            if (totalLen > 0) {
                ex.getResponseHeaders().set("Content-Type", "application/octet-stream");
                ex.sendResponseHeaders(200, -1);
                ex.close();
                return;
            }
            okhttp3.Request headReq = new okhttp3.Request.Builder()
                    .url(rawUrl)
                    .head()
                    .header("User-Agent", DownloaderImpl.USER_AGENT)
                    .build();
            try (okhttp3.Response resp = DownloaderImpl.getInstance().getClient().newCall(headReq).execute()) {
                String ct = resp.header("Content-Type");
                if (ct != null) ex.getResponseHeaders().set("Content-Type", ct);
                ex.sendResponseHeaders(resp.code(), -1);
            } finally {
                ex.close();
            }
            return;
        }

        // Fast chunked path for googlevideo.com streams with known clen (eliminates YouTube throttling)
        if (totalLen > 0 && rawUrl.contains("googlevideo.com")) {
            long start = 0;
            long end = totalLen - 1;
            boolean isPartial = false;

            if (rangeHeader != null) {
                Matcher m = RANGE_HEADER_PATTERN.matcher(rangeHeader);
                if (m.find()) {
                    start = Long.parseLong(m.group(1));
                    String endStr = m.group(2);
                    if (endStr != null && !endStr.isEmpty()) {
                        end = Math.min(Long.parseLong(endStr), totalLen - 1);
                    } else {
                        // Cap open-ended <video> Range: bytes=start- to a fast 2 MB window
                        end = Math.min(start + OPEN_RANGE_WINDOW - 1, totalLen - 1);
                    }
                    isPartial = true;
                }
            }

            if (start >= totalLen || start > end) {
                ex.getResponseHeaders().set("Content-Range", "bytes */" + totalLen);
                ex.sendResponseHeaders(416, -1);
                ex.close();
                return;
            }

            long contentLen = end - start + 1;
            OkHttpClient client = DownloaderImpl.getInstance().getClient();

            // Probe/fetch first chunk BEFORE sending response headers so upstream 403/404 propagates cleanly
            long firstChunkEnd = Math.min(start + CHUNK_SIZE - 1, end);
            String firstChunkUrl = buildChunkUrl(rawUrl, start, firstChunkEnd);
            okhttp3.Request firstReq = new okhttp3.Request.Builder()
                    .url(firstChunkUrl)
                    .header("User-Agent", DownloaderImpl.USER_AGENT)
                    .build();

            try (okhttp3.Response firstResp = client.newCall(firstReq).execute()) {
                int code = firstResp.code();
                if (code < 200 || code >= 300) {
                    ex.sendResponseHeaders(code, -1);
                    ex.close();
                    return;
                }
                String ct = firstResp.header("Content-Type");
                ex.getResponseHeaders().set("Content-Type", ct != null ? ct : "application/octet-stream");
                if (isPartial) {
                    ex.getResponseHeaders().set("Content-Range", "bytes " + start + "-" + end + "/" + totalLen);
                    ex.sendResponseHeaders(206, contentLen);
                } else {
                    ex.sendResponseHeaders(200, contentLen);
                }

                try (OutputStream out = ex.getResponseBody()) {
                    ResponseBody firstBody = firstResp.body();
                    if (firstBody != null) {
                        copyStream(firstBody.byteStream(), out);
                    }

                    long pos = firstChunkEnd + 1;
                    while (pos <= end) {
                        long chunkEnd = Math.min(pos + CHUNK_SIZE - 1, end);
                        String chunkUrl = buildChunkUrl(rawUrl, pos, chunkEnd);
                        okhttp3.Request req = new okhttp3.Request.Builder()
                                .url(chunkUrl)
                                .header("User-Agent", DownloaderImpl.USER_AGENT)
                                .build();
                        try (okhttp3.Response chunkResp = client.newCall(req).execute()) {
                            if (!chunkResp.isSuccessful() || chunkResp.body() == null) {
                                break;
                            }
                            copyStream(chunkResp.body().byteStream(), out);
                        }
                        pos = chunkEnd + 1;
                    }
                }
            } catch (IOException clientClosed) {
                // Client aborted range request (normal during seeking)
            } finally {
                ex.close();
            }
            return;
        }

        // Generic pass-through proxy (if clen is absent)
        okhttp3.Request.Builder reqBuilder = new okhttp3.Request.Builder()
                .url(rawUrl)
                .header("User-Agent", DownloaderImpl.USER_AGENT);
        if (rangeHeader != null && !rangeHeader.isBlank()) {
            reqBuilder.header("Range", rangeHeader);
        }

        try (okhttp3.Response resp = DownloaderImpl.getInstance().getClient().newCall(reqBuilder.build()).execute()) {
            String ct = resp.header("Content-Type");
            if (ct != null) ex.getResponseHeaders().set("Content-Type", ct);
            String cr = resp.header("Content-Range");
            if (cr != null) ex.getResponseHeaders().set("Content-Range", cr);
            ResponseBody body = resp.body();
            long len = body != null ? body.contentLength() : -1;
            ex.sendResponseHeaders(resp.code(), len > 0 ? len : 0);
            if (body != null) {
                try (OutputStream out = ex.getResponseBody()) {
                    copyStream(body.byteStream(), out);
                }
            }
        } catch (IOException ignored) {
        } finally {
            ex.close();
        }
    }

    // ── /proxy/image?url=... (No-Referer cached avatar/thumbnail proxy) ──────

    private static void handleProxyImage(HttpExchange ex) throws IOException {
        if (handleCorsPreflight(ex)) return;

        String rawUrl = getQueryParam(ex.getRequestURI(), "url");
        if (rawUrl == null || rawUrl.isBlank()) {
            sendError(ex, 400, "Missing url parameter");
            return;
        }
        String normalized = normalizeAvatarUrl(rawUrl);
        if (normalized == null || !isAllowedImageHost(normalized)) {
            sendError(ex, 403, "Disallowed image host");
            return;
        }

        CachedImage cached = IMAGE_CACHE.get(normalized);
        if (cached == null) {
            okhttp3.Request req = new okhttp3.Request.Builder()
                    .url(normalized)
                    .header("User-Agent", DownloaderImpl.USER_AGENT)
                    .build();
            try (okhttp3.Response resp = DownloaderImpl.getInstance().getClient().newCall(req).execute()) {
                if (!resp.isSuccessful() || resp.body() == null) {
                    sendError(ex, resp.code(), "Image fetch failed");
                    return;
                }
                String ct = resp.header("Content-Type");
                if (ct == null || ct.isBlank()) ct = "image/jpeg";
                byte[] bytes = resp.body().bytes();
                cached = new CachedImage(ct, bytes);
                IMAGE_CACHE.put(normalized, cached);
            }
        }

        addCorsHeaders(ex.getResponseHeaders());
        ex.getResponseHeaders().set("Content-Type", cached.contentType());
        ex.getResponseHeaders().set("Cache-Control", "public, max-age=86400");
        ex.sendResponseHeaders(200, cached.bytes().length);
        try (OutputStream out = ex.getResponseBody()) {
            out.write(cached.bytes());
        } finally {
            ex.close();
        }
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    private static boolean handleCorsPreflight(HttpExchange ex) throws IOException {
        if ("OPTIONS".equalsIgnoreCase(ex.getRequestMethod())) {
            addCorsHeaders(ex.getResponseHeaders());
            ex.sendResponseHeaders(204, -1);
            ex.close();
            return true;
        }
        return false;
    }

    private static void addCorsHeaders(Headers h) {
        h.set("Access-Control-Allow-Origin", "*");
        h.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
        h.set("Access-Control-Allow-Headers", "Range, Content-Type, Accept");
        h.set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges");
    }

    private static void sendJson(HttpExchange ex, int status, Object obj) throws IOException {
        byte[] bytes = GSON.toJson(obj).getBytes(StandardCharsets.UTF_8);
        addCorsHeaders(ex.getResponseHeaders());
        ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream out = ex.getResponseBody()) {
            out.write(bytes);
        } finally {
            ex.close();
        }
    }

    private static void sendError(HttpExchange ex, int status, String message) throws IOException {
        Map<String, Object> err = new LinkedHashMap<>();
        err.put("error", message != null ? message : "Internal error");
        sendJson(ex, status, err);
    }

    private static String getQueryParam(URI uri, String key) {
        String rawQuery = uri.getRawQuery();
        if (rawQuery == null || rawQuery.isEmpty()) return null;
        for (String pair : rawQuery.split("&")) {
            int eq = pair.indexOf('=');
            String k = eq >= 0 ? pair.substring(0, eq) : pair;
            if (key.equals(URLDecoder.decode(k, StandardCharsets.UTF_8))) {
                return eq >= 0 ? URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8) : "";
            }
        }
        return null;
    }

    private static String toProxyStreamUrl(String rawUrl) {
        return "http://127.0.0.1:" + serverPort + "/proxy/stream?url="
                + URLEncoder.encode(rawUrl, StandardCharsets.UTF_8);
    }

    private static Map<String, Long> buildRange(int start, int end) {
        if (start < 0 || end <= start) return null;
        Map<String, Long> r = new LinkedHashMap<>();
        r.put("start", (long) start);
        r.put("end", (long) end);
        return r;
    }

    private static String pickBestImageUrl(List<Image> images) {
        if (images == null || images.isEmpty()) return null;
        Image best = null;
        for (Image img : images) {
            if (img == null || img.getUrl() == null) continue;
            String norm = normalizeAvatarUrl(img.getUrl());
            if (norm == null) continue;
            if (best == null || img.getWidth() > best.getWidth()) {
                best = img;
            }
        }
        return best != null ? normalizeAvatarUrl(best.getUrl()) : null;
    }

    private static String normalizeAvatarUrl(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || trimmed.contains("fcrop64")) return null;
        if (trimmed.startsWith("//")) return "https:" + trimmed;
        if (trimmed.startsWith("https://")) return trimmed;
        if (trimmed.startsWith("http://")) return "https://" + trimmed.substring(7);
        return null;
    }

    private static String normalizeToChannelUrl(String input) {
        String clean = input.endsWith("/") ? input.substring(0, input.length() - 1) : input;
        if (clean.startsWith("http://") || clean.startsWith("https://")) return clean;
        if (clean.startsWith("@")) return "https://www.youtube.com/" + clean;
        if (clean.startsWith("UC") && clean.length() >= 20) return "https://www.youtube.com/channel/" + clean;
        return "https://www.youtube.com/@" + clean;
    }

    private static String normalizeToPlaylistUrl(String input) {
        if (input.startsWith("http://") || input.startsWith("https://")) {
            String listId = extractPlaylistId(input);
            if (!listId.isBlank()) return "https://www.youtube.com/playlist?list=" + listId;
            return input;
        }
        String clean = input.startsWith("list=") ? input.substring(5) : input;
        return "https://www.youtube.com/playlist?list=" + clean;
    }

    private static String extractPlaylistId(String url) {
        int idx = url.indexOf("list=");
        if (idx >= 0) {
            String rest = url.substring(idx + 5);
            int amp = rest.indexOf('&');
            return amp >= 0 ? rest.substring(0, amp) : rest;
        }
        return url;
    }

    private static String extractHandle(String rawInput, String url) {
        if (rawInput != null && rawInput.startsWith("@")) return rawInput;
        if (url != null) {
            int idx = url.indexOf("/@");
            if (idx >= 0) {
                String rest = url.substring(idx + 1);
                int slash = rest.indexOf('/');
                int q = rest.indexOf('?');
                int end = rest.length();
                if (slash >= 0) end = Math.min(end, slash);
                if (q >= 0) end = Math.min(end, q);
                return rest.substring(0, end);
            }
        }
        return null;
    }

    private static String extractChannelIdFromUrl(String url) {
        if (url == null || url.isBlank()) return null;
        int idx = url.indexOf("/channel/");
        if (idx >= 0) {
            String rest = url.substring(idx + 9);
            int slash = rest.indexOf('/');
            int q = rest.indexOf('?');
            int end = rest.length();
            if (slash >= 0) end = Math.min(end, slash);
            if (q >= 0) end = Math.min(end, q);
            return rest.substring(0, end);
        }
        return null;
    }

    private static String extractVideoId(String url) {
        if (url == null || url.isBlank()) return null;
        Matcher m = VIDEO_ID_PATTERN.matcher(url);
        return m.find() ? m.group(1) : null;
    }

    private static int parseHeight(String resolution) {
        if (resolution == null) return 0;
        Matcher m = HEIGHT_PATTERN.matcher(resolution);
        return m.find() ? Integer.parseInt(m.group(1)) : 0;
    }

    private static long parseClen(String url) {
        Matcher m = CLEN_QUERY_PATTERN.matcher(url);
        if (m.find()) {
            try {
                return Long.parseLong(m.group(1));
            } catch (NumberFormatException ignored) {
            }
        }
        return -1;
    }

    private static String buildChunkUrl(String baseUrl, long start, long end) {
        String cleaned = RANGE_QUERY_PATTERN.matcher(baseUrl).replaceAll("$1");
        if (cleaned.endsWith("&") || cleaned.endsWith("?")) {
            cleaned = cleaned.substring(0, cleaned.length() - 1);
        }
        String sep = cleaned.contains("?") ? "&" : "?";
        return cleaned + sep + "range=" + start + "-" + end;
    }

    private static boolean isAllowedMediaHost(String url) {
        try {
            URI u = URI.create(url);
            String host = u.getHost();
            if (host == null) return false;
            String h = host.toLowerCase(Locale.ROOT);
            return h.endsWith("googlevideo.com") || h.endsWith("youtube.com") || h.endsWith("ytimg.com");
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean isAllowedImageHost(String url) {
        try {
            URI u = URI.create(url);
            String host = u.getHost();
            if (host == null) return false;
            String h = host.toLowerCase(Locale.ROOT);
            return h.endsWith("yt3.googleusercontent.com")
                    || h.endsWith("googleusercontent.com")
                    || h.endsWith("ggpht.com")
                    || h.endsWith("ytimg.com");
        } catch (Exception e) {
            return false;
        }
    }

    private static void copyStream(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[32 * 1024];
        int n;
        while ((n = in.read(buf)) != -1) {
            out.write(buf, 0, n);
        }
    }

    private static String safeMessage(Exception e) {
        String msg = e.getMessage();
        return (msg != null && !msg.isBlank()) ? msg : e.getClass().getSimpleName();
    }
}
