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
import org.schabi.newpipe.extractor.Page;
import org.schabi.newpipe.extractor.ServiceList;
import org.schabi.newpipe.extractor.StreamingService;
import org.schabi.newpipe.extractor.channel.ChannelExtractor;
import org.schabi.newpipe.extractor.channel.ChannelInfoItem;
import org.schabi.newpipe.extractor.channel.tabs.ChannelTabExtractor;
import org.schabi.newpipe.extractor.channel.tabs.ChannelTabs;
import org.schabi.newpipe.extractor.exceptions.ExtractionException;
import org.schabi.newpipe.extractor.localization.DateWrapper;
import org.schabi.newpipe.extractor.localization.Localization;
import org.schabi.newpipe.extractor.playlist.PlaylistExtractor;
import org.schabi.newpipe.extractor.playlist.PlaylistInfoItem;
import org.schabi.newpipe.extractor.search.SearchExtractor;
import org.schabi.newpipe.extractor.services.youtube.ItagItem;
import org.schabi.newpipe.extractor.stream.AudioStream;
import org.schabi.newpipe.extractor.stream.AudioTrackType;
import org.schabi.newpipe.extractor.stream.DeliveryMethod;
import org.schabi.newpipe.extractor.stream.Description;
import org.schabi.newpipe.extractor.stream.StreamInfo;
import org.schabi.newpipe.extractor.stream.StreamInfoItem;
import org.schabi.newpipe.extractor.stream.StreamSegment;
import org.schabi.newpipe.extractor.stream.StreamType;
import org.schabi.newpipe.extractor.stream.SubtitlesStream;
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
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Local NewPipeExtractor + Chunked Stream/Image/Subtitle Proxy sidecar for SelectTube Desktop.
 */
public final class Main {
    private static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();
    private static final long CHUNK_SIZE = 1024L * 1024L;
    private static final long OPEN_RANGE_WINDOW = 2L * 1024L * 1024L;
    private static final Pattern RANGE_HEADER_PATTERN = Pattern.compile("bytes=(\\d+)-(\\d*)");
    private static final Pattern CLEN_QUERY_PATTERN = Pattern.compile("[?&]clen=(\\d+)");
    private static final Pattern RANGE_QUERY_PATTERN = Pattern.compile("([?&])range=[^&]*(&|$)");
    private static final Pattern HEIGHT_PATTERN = Pattern.compile("(\\d{3,4})p");
    private static final Pattern VIDEO_ID_PATTERN = Pattern.compile("(?:v=|/shorts/|youtu\\.be/|/embed/)([A-Za-z0-9_-]{11})");
    private static final Pattern FMT_QUERY_PATTERN = Pattern.compile("([?&])fmt=[^&]*");
    private static final Pattern LANG_QUERY_PATTERN = Pattern.compile("[?&]lang=([^&]+)");
    private static final Pattern NAME_QUERY_PATTERN = Pattern.compile("[?&]name=[^&]*");
    private static final Pattern TLANG_QUERY_PATTERN = Pattern.compile("([?&])tlang=[^&]*");
    private static final Pattern CHAPTER_START_PATTERN = Pattern.compile(
            "^\\s*[-•*]?\\s*(?:\\[|\\()?((\\d{1,2}:)?[0-5]?\\d:[0-5]\\d)(?:\\]|\\))?\\s*[-–—:]?\\s*(.+)$"
    );
    private static final Pattern CHAPTER_END_PATTERN = Pattern.compile(
            "^\\s*(.+?)\\s*[-–—:]?\\s*(?:\\[|\\()?((\\d{1,2}:)?[0-5]?\\d:[0-5]\\d)(?:\\]|\\))?\\s*$"
    );

    private static volatile int serverPort;

    private static final Map<String, CachedAsset> IMAGE_CACHE = Collections.synchronizedMap(
            new LinkedHashMap<>(256, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, CachedAsset> eldest) {
                    return size() > 200;
                }
            }
    );

    private static final Map<String, CachedAsset> SUBTITLE_CACHE = Collections.synchronizedMap(
            new LinkedHashMap<>(64, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, CachedAsset> eldest) {
                    return size() > 64;
                }
            }
    );

    private static final Map<String, TabPageCursor> TAB_PAGE_CACHE = Collections.synchronizedMap(
            new LinkedHashMap<>(256, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, TabPageCursor> eldest) {
                    return size() > 256;
                }
            }
    );

    private record CachedAsset(String contentType, byte[] bytes) {}
    private record TabPageCursor(ChannelTabExtractor extractor, Page nextPage, String channelId, String channelName, String tabKey) {}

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
        server.createContext("/channel/tab", Main::handleChannelTab);
        server.createContext("/search", Main::handleSearch);
        server.createContext("/search/videos", Main::handleSearchVideos);
        server.createContext("/playlist", Main::handlePlaylist);
        server.createContext("/proxy/stream", Main::handleProxyStream);
        server.createContext("/proxy/image", Main::handleProxyImage);
        server.createContext("/proxy/subtitle", Main::handleProxySubtitle);

        server.start();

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
            String bannerUrl = pickBestBannerUrl(extractor.getBanners());
            String handle = extractHandle(trimmed, extractor.getUrl());
            String description = null;
            try {
                String d = extractor.getDescription();
                if (d != null && !d.isBlank()) description = d.trim();
            } catch (Throwable ignored) {
            }
            long subCount = -1L;
            try {
                subCount = extractor.getSubscriberCount();
            } catch (Throwable ignored) {
            }

            Map<String, Object> out = new LinkedHashMap<>();
            out.put("channelId", id);
            out.put("name", name);
            out.put("handle", handle);
            out.put("thumbnailUrl", avatarUrl);
            out.put("bannerUrl", bannerUrl);
            out.put("description", description);
            out.put("subscriberCount", subCount >= 0 ? subCount : null);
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

    // ── /channel/tab?id=<channelId>&tab=<videos|shorts|live|playlists>&cursor=<token> ──

    private static void handleChannelTab(HttpExchange ex) throws IOException {
        if (handleCorsPreflight(ex)) return;
        try {
            String cursor = getQueryParam(ex.getRequestURI(), "cursor");
            if (cursor != null && !cursor.isBlank()) {
                TabPageCursor saved = TAB_PAGE_CACHE.remove(cursor.trim());
                if (saved == null) {
                    sendError(ex, 404, "Page token expired");
                    return;
                }
                ListExtractor.InfoItemsPage<InfoItem> nextPageData = saved.extractor().getPage(saved.nextPage());
                Map<String, Object> payload = serializeChannelTabPage(
                        saved.extractor(),
                        nextPageData,
                        saved.channelId(),
                        saved.channelName(),
                        saved.tabKey()
                );
                sendJson(ex, 200, payload);
                return;
            }

            String channelId = getQueryParam(ex.getRequestURI(), "id");
            if (channelId == null || channelId.isBlank()) {
                sendError(ex, 400, "Missing id parameter");
                return;
            }
            String tabParam = getQueryParam(ex.getRequestURI(), "tab");
            String tabKey = mapChannelTabKey(tabParam);

            StreamingService yt = ServiceList.YouTube;
            String trimmedId = channelId.trim();
            ChannelTabExtractor tabExtractor = yt.getChannelTabExtractorFromId(trimmedId, tabKey);
            tabExtractor.fetchPage();

            String fallbackName = "";
            try {
                fallbackName = tabExtractor.getName();
            } catch (Throwable ignored) {
            }

            ListExtractor.InfoItemsPage<InfoItem> initialPage = tabExtractor.getInitialPage();
            Map<String, Object> payload = serializeChannelTabPage(
                    tabExtractor,
                    initialPage,
                    trimmedId,
                    fallbackName,
                    tabKey
            );
            sendJson(ex, 200, payload);
        } catch (Exception e) {
            sendError(ex, 500, safeMessage(e));
        }
    }

    private static Map<String, Object> serializeChannelTabPage(
            ChannelTabExtractor extractor,
            ListExtractor.InfoItemsPage<InfoItem> page,
            String channelId,
            String fallbackChannelName,
            String tabKey
    ) {
        List<Map<String, Object>> videos = new ArrayList<>();
        List<Map<String, Object>> playlists = new ArrayList<>();

        if (page != null && page.getItems() != null) {
            for (InfoItem item : page.getItems()) {
                if (item instanceof StreamInfoItem streamItem) {
                    Map<String, Object> v = serializeStreamInfoItem(streamItem, channelId, fallbackChannelName);
                    if (v != null) {
                        if (ChannelTabs.VIDEOS.equals(tabKey) && Boolean.TRUE.equals(v.get("isLive"))) {
                            continue;
                        }
                        videos.add(v);
                    }
                } else if (item instanceof PlaylistInfoItem plItem) {
                    String plUrl = plItem.getUrl() != null ? plItem.getUrl() : "";
                    String plId = extractPlaylistId(plUrl);
                    if (plId == null || plId.isBlank()) continue;

                    String thumb = pickBestImageUrl(plItem.getThumbnails());
                    String upName = plItem.getUploaderName();
                    if (upName == null || upName.isBlank()) {
                        upName = fallbackChannelName != null && !fallbackChannelName.isBlank()
                                ? fallbackChannelName
                                : null;
                    }

                    Map<String, Object> p = new LinkedHashMap<>();
                    p.put("playlistId", plId);
                    p.put("name", plItem.getName() != null ? plItem.getName() : "Playlist");
                    p.put("channelName", upName);
                    p.put("thumbnailUrl", thumb);
                    p.put("videoCount", Math.max(0L, plItem.getStreamCount()));
                    playlists.add(p);
                }
            }
        }

        String nextCursor = null;
        if (page != null && page.hasNextPage() && page.getNextPage() != null) {
            nextCursor = UUID.randomUUID().toString();
            TAB_PAGE_CACHE.put(
                    nextCursor,
                    new TabPageCursor(extractor, page.getNextPage(), channelId, fallbackChannelName, tabKey)
            );
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("videos", videos);
        out.put("playlists", playlists);
        out.put("nextCursor", nextCursor);
        return out;
    }

    private static Map<String, Object> serializeStreamInfoItem(
            StreamInfoItem streamItem,
            String fallbackChannelId,
            String fallbackChannelName
    ) {
        String vid = extractVideoId(streamItem.getUrl());
        if (vid == null || vid.isBlank()) return null;

        String chName = streamItem.getUploaderName();
        if (chName == null || chName.isBlank()) {
            chName = fallbackChannelName != null && !fallbackChannelName.isBlank()
                    ? fallbackChannelName
                    : "Channel";
        }
        String uploaderUrl = streamItem.getUploaderUrl();
        String chId = extractChannelIdFromUrl(uploaderUrl);
        if (chId == null || chId.isBlank()) {
            chId = fallbackChannelId != null ? fallbackChannelId : "";
        }
        String uploaderHandle = extractHandle(uploaderUrl, uploaderUrl);

        String pubAt = "";
        DateWrapper ud = streamItem.getUploadDate();
        if (ud != null && ud.offsetDateTime() != null) {
            pubAt = ud.offsetDateTime().toString();
        }
        String textualDate = null;
        try {
            textualDate = streamItem.getTextualUploadDate();
        } catch (Throwable ignored) {
        }
        long dur = streamItem.getDuration();
        String thumb = pickBestImageUrl(streamItem.getThumbnails());
        if (thumb == null) {
            thumb = "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg";
        }

        StreamType streamType = streamItem.getStreamType();
        boolean isLive = streamType == StreamType.LIVE_STREAM
                || streamType == StreamType.AUDIO_LIVE_STREAM;

        Map<String, Object> v = new LinkedHashMap<>();
        v.put("videoId", vid);
        v.put("title", streamItem.getName() != null ? streamItem.getName() : "Untitled");
        v.put("channelName", chName);
        v.put("channelId", chId);
        v.put("uploaderHandle", uploaderHandle);
        v.put("thumbnailUrl", thumb);
        v.put("publishedAt", pubAt);
        v.put("textualDate", textualDate);
        v.put("durationSeconds", dur > 0 ? dur : null);
        v.put("isShort", streamItem.isShortFormContent());
        v.put("isLive", isLive);
        return v;
    }

    private static String mapChannelTabKey(String raw) {
        if (raw == null) return ChannelTabs.VIDEOS;
        return switch (raw.trim().toLowerCase(Locale.ROOT)) {
            case "shorts" -> ChannelTabs.SHORTS;
            case "live", "livestreams" -> ChannelTabs.LIVESTREAMS;
            case "playlists" -> ChannelTabs.PLAYLISTS;
            default -> ChannelTabs.VIDEOS;
        };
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

    // ── /search/videos?q=... ─────────────────────────────────────────────────

    private static void handleSearchVideos(HttpExchange ex) throws IOException {
        if (handleCorsPreflight(ex)) return;
        try {
            String q = getQueryParam(ex.getRequestURI(), "q");
            if (q == null || q.isBlank()) {
                sendJson(ex, 200, Collections.emptyList());
                return;
            }
            StreamingService yt = ServiceList.YouTube;
            SearchExtractor searchExtractor = yt.getSearchExtractor(
                    q.trim(),
                    Collections.singletonList("videos"),
                    null
            );
            searchExtractor.fetchPage();
            ListExtractor.InfoItemsPage<InfoItem> page = searchExtractor.getInitialPage();
            List<Map<String, Object>> out = new ArrayList<>();
            if (page != null && page.getItems() != null) {
                for (InfoItem item : page.getItems()) {
                    if (!(item instanceof StreamInfoItem streamItem)) continue;
                    Map<String, Object> serialized = serializeStreamInfoItem(streamItem, "", "");
                    if (serialized != null) out.add(serialized);
                }
            }
            sendJson(ex, 200, out);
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

            Map<String, AudioCandidate> audioByLabel = new LinkedHashMap<>();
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

                    String label = getAudioTrackDisplayName(a);
                    String langCode = a.getAudioLocale() != null ? a.getAudioLocale().toLanguageTag() : "";
                    boolean isOriginal = a.getAudioTrackType() == AudioTrackType.ORIGINAL
                            || label.toLowerCase(Locale.ROOT).contains("original");

                    boolean hasDash = initRange != null && indexRange != null;
                    long score = (hasDash ? 10_000_000_000L : 0L)
                            + (isM4a ? 1_000_000_000L : 0L)
                            + bitrate;

                    String key = label.toLowerCase(Locale.ROOT);
                    AudioCandidate prev = audioByLabel.get(key);
                    if (prev == null || score > prev.score) {
                        Map<String, Object> track = new LinkedHashMap<>();
                        track.put("id", "");
                        track.put("url", toProxyStreamUrl(rawUrl));
                        track.put("mimeType", isM4a ? "audio/mp4" : "audio/webm");
                        track.put("codecs", codec);
                        track.put("bitrate", bitrate);
                        track.put("label", label);
                        track.put("languageCode", langCode.isBlank() ? null : langCode);
                        track.put("isOriginal", isOriginal);
                        track.put("initRange", initRange);
                        track.put("indexRange", indexRange);
                        audioByLabel.put(key, new AudioCandidate(track, score, isOriginal, label));
                    }
                }
            }

            List<AudioCandidate> sortedAudio = new ArrayList<>(audioByLabel.values());
            sortedAudio.sort((a, b) -> {
                if (a.isOriginal != b.isOriginal) return a.isOriginal ? -1 : 1;
                return a.label.compareToIgnoreCase(b.label);
            });

            List<Map<String, Object>> audioTracks = new ArrayList<>();
            for (int i = 0; i < sortedAudio.size(); i++) {
                Map<String, Object> track = sortedAudio.get(i).track;
                track.put("id", "audio_" + i);
                audioTracks.add(track);
            }

            boolean hasDashAudio = audioTracks.stream()
                    .anyMatch(t -> t.get("initRange") != null && t.get("indexRange") != null);
            String bestAudioUrl = !audioTracks.isEmpty() ? (String) audioTracks.get(0).get("url") : null;

            TreeMap<Integer, Map<String, Object>> byHeight = new TreeMap<>(Comparator.reverseOrder());
            List<VideoStream> muxed = info.getVideoStreams() != null ? info.getVideoStreams() : Collections.emptyList();
            List<VideoStream> videoOnly = info.getVideoOnlyStreams() != null ? info.getVideoOnlyStreams() : Collections.emptyList();

            addVideoStreams(byHeight, muxed, true, hasDashAudio, bestAudioUrl);
            addVideoStreams(byHeight, videoOnly, false, hasDashAudio, bestAudioUrl);

            List<Map<String, Object>> streams = new ArrayList<>(byHeight.values());
            if (streams.isEmpty()) {
                sendError(ex, 502, "No playable streams returned");
                return;
            }

            List<Map<String, Object>> subtitles = extractSubtitles(info.getSubtitles());
            String description = formatDescriptionText(info.getDescription());
            double durationSec = Math.max(0.0, info.getDuration());
            List<Map<String, Object>> chapters = extractChapters(info.getStreamSegments(), description, durationSec);

            String thumb = pickBestImageUrl(info.getThumbnails());
            if (thumb == null) {
                thumb = "https://i.ytimg.com/vi/" + videoId + "/maxresdefault.jpg";
            }

            String uploadDate = null;
            DateWrapper ud = info.getUploadDate();
            if (ud != null && ud.offsetDateTime() != null) {
                uploadDate = ud.offsetDateTime().toLocalDate().toString();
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
            out.put("subtitles", subtitles);

            sendJson(ex, 200, out);
        } catch (ExtractionException e) {
            sendError(ex, 502, extractAvailabilityMessage(e));
        } catch (Exception e) {
            sendError(ex, 500, safeMessage(e));
        }
    }

    private static String extractAvailabilityMessage(Throwable t) {
        Throwable cur = t;
        int depth = 0;
        String first = null;
        while (cur != null && depth < 6) {
            String msg = cur.getMessage();
            if (msg != null && !msg.isBlank()) {
                if (first == null) first = msg.trim();
                String lower = msg.toLowerCase(Locale.ROOT);
                if (lower.contains("live_stream_offline")
                        || lower.contains("premieres in")
                        || lower.contains("live event will begin")
                        || lower.contains("scheduled for")
                        || lower.contains("private_video")
                        || lower.contains("video_unavailable")
                        || lower.contains("private video")
                        || lower.contains("removed by the uploader")
                        || lower.contains("this video is unavailable")
                        || lower.contains("age_restricted")
                        || lower.contains("age-restricted")
                        || lower.contains("confirm your age")
                        || lower.contains("login_required")
                        || lower.contains("sign in to confirm")
                        || lower.contains("join_membership")
                        || lower.contains("members-only")
                        || lower.contains("members only")
                        || lower.contains("requires payment")
                        || lower.contains("geo_restricted")
                        || lower.contains("not available in your country")
                        || lower.contains("blocked it in your country")) {
                    return msg.trim();
                }
            }
            cur = cur.getCause();
            depth++;
        }
        return first != null ? first : t.getClass().getSimpleName();
    }

    private record AudioCandidate(Map<String, Object> track, long score, boolean isOriginal, String label) {}

    private static String getAudioTrackDisplayName(AudioStream stream) {
        String trackName = stream.getAudioTrackName();
        if (trackName != null && !trackName.isBlank()) {
            return trackName.trim();
        }
        Locale loc = stream.getAudioLocale();
        if (loc != null) {
            String localeName = loc.getDisplayName(Locale.ENGLISH);
            if (localeName != null && !localeName.isBlank()) {
                return localeName.trim();
            }
        }
        return "Default";
    }

    private static List<Map<String, Object>> extractSubtitles(List<SubtitlesStream> rawList) {
        if (rawList == null || rawList.isEmpty()) return Collections.emptyList();

        Map<String, Map<String, Object>> byName = new LinkedHashMap<>();
        for (SubtitlesStream sub : rawList) {
            if (sub == null || !sub.isUrl()) continue;
            String rawUrl = sub.getContent();
            if (rawUrl == null || rawUrl.isBlank()) continue;

            String vttUrl;
            if (FMT_QUERY_PATTERN.matcher(rawUrl).find()) {
                vttUrl = FMT_QUERY_PATTERN.matcher(rawUrl).replaceAll("$1fmt=vtt");
            } else if (rawUrl.contains("?")) {
                vttUrl = rawUrl + "&fmt=vtt";
            } else {
                vttUrl = rawUrl + "?fmt=vtt";
            }

            String langCode = sub.getLanguageTag();
            if (langCode == null || langCode.isBlank()) {
                langCode = sub.getLocale() != null ? sub.getLocale().getLanguage() : "";
            }

            if (langCode != null && !langCode.isBlank()) {
                Matcher langMatch = LANG_QUERY_PATTERN.matcher(vttUrl);
                if (langMatch.find()) {
                    String urlLang = langMatch.group(1);
                    if (urlLang != null && !urlLang.equalsIgnoreCase(langCode)) {
                        vttUrl = NAME_QUERY_PATTERN.matcher(vttUrl).replaceAll("");
                        String targetCode = (sub.getLocale() != null && !sub.getLocale().getLanguage().isBlank())
                                ? sub.getLocale().getLanguage()
                                : langCode.split("[-_]")[0];
                        if (TLANG_QUERY_PATTERN.matcher(vttUrl).find()) {
                            vttUrl = TLANG_QUERY_PATTERN.matcher(vttUrl).replaceAll("$1tlang=" + targetCode);
                        } else {
                            vttUrl = vttUrl + "&tlang=" + targetCode;
                        }
                    }
                }
            }

            String displayName = sub.getDisplayLanguageName();
            if (displayName == null || displayName.isBlank()) {
                displayName = sub.getLocale() != null
                        ? sub.getLocale().getDisplayName(Locale.ENGLISH)
                        : "Unknown";
            }
            if (displayName == null || displayName.isBlank()) {
                displayName = "Unknown";
            }

            boolean isAuto = sub.isAutoGenerated();
            String key = displayName.toLowerCase(Locale.ROOT);
            Map<String, Object> existing = byName.get(key);
            if (existing != null && !Boolean.TRUE.equals(existing.get("isAutoGenerated"))) {
                continue;
            }

            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("languageCode", langCode != null ? langCode : "");
            entry.put("displayName", displayName);
            entry.put("url", toProxySubtitleUrl(vttUrl));
            entry.put("isAutoGenerated", isAuto);
            byName.put(key, entry);
        }

        List<Map<String, Object>> out = new ArrayList<>(byName.values());
        out.sort((a, b) -> {
            boolean aAuto = Boolean.TRUE.equals(a.get("isAutoGenerated"));
            boolean bAuto = Boolean.TRUE.equals(b.get("isAutoGenerated"));
            if (aAuto != bAuto) return aAuto ? 1 : -1;
            return ((String) a.get("displayName")).compareToIgnoreCase((String) b.get("displayName"));
        });
        return out;
    }

    private static String formatDescriptionText(Description desc) {
        if (desc == null || desc.content() == null || desc.content().isBlank()) return null;
        String text = desc.content();
        if (desc.type() == Description.Type.HTML) {
            text = text
                    .replaceAll("(?i)<br\\s*/?>", "\n")
                    .replaceAll("(?i)</p>", "\n\n")
                    .replaceAll("<[^>]+>", "")
                    .replace("&amp;", "&")
                    .replace("&lt;", "<")
                    .replace("&gt;", ">")
                    .replace("&quot;", "\"")
                    .replace("&#39;", "'")
                    .replace("&nbsp;", " ");
        }
        return text.trim();
    }

    private static List<Map<String, Object>> extractChapters(
            List<StreamSegment> segs,
            String descriptionText,
            double durationSec
    ) {
        List<Map<String, Object>> chapters = new ArrayList<>();
        if (segs != null && !segs.isEmpty()) {
            for (int i = 0; i < segs.size(); i++) {
                StreamSegment seg = segs.get(i);
                String title = seg.getTitle();
                if (title == null || title.isBlank()) title = "Chapter";
                double start = Math.max(0.0, seg.getStartTimeSeconds());
                double end = (i + 1 < segs.size())
                        ? segs.get(i + 1).getStartTimeSeconds()
                        : durationSec;
                Map<String, Object> ch = new LinkedHashMap<>();
                ch.put("title", title.trim());
                ch.put("startSeconds", start);
                ch.put("endSeconds", Math.max(start, end));
                chapters.add(ch);
            }
            return chapters;
        }

        if (descriptionText == null || descriptionText.isBlank()) {
            return chapters;
        }

        Map<Long, String> parsed = new TreeMap<>();
        for (String line : descriptionText.split("\\r?\\n")) {
            String trimmed = line.trim();
            if (trimmed.isEmpty()) continue;

            Matcher startM = CHAPTER_START_PATTERN.matcher(trimmed);
            if (startM.matches()) {
                Long sec = parseTimestampToSeconds(startM.group(1));
                String title = cleanChapterTitle(startM.group(3));
                if (sec != null && !title.isEmpty() && (durationSec <= 0 || sec < durationSec)) {
                    parsed.putIfAbsent(sec, title);
                    continue;
                }
            }

            Matcher endM = CHAPTER_END_PATTERN.matcher(trimmed);
            if (endM.matches()) {
                String title = cleanChapterTitle(endM.group(1));
                Long sec = parseTimestampToSeconds(endM.group(2));
                if (sec != null && !title.isEmpty() && (durationSec <= 0 || sec < durationSec)) {
                    parsed.putIfAbsent(sec, title);
                }
            }
        }

        if (parsed.size() < 2) {
            return chapters;
        }

        List<Map.Entry<Long, String>> entries = new ArrayList<>(parsed.entrySet());
        for (int i = 0; i < entries.size(); i++) {
            double start = entries.get(i).getKey();
            double end = (i + 1 < entries.size())
                    ? entries.get(i + 1).getKey()
                    : durationSec;
            Map<String, Object> ch = new LinkedHashMap<>();
            ch.put("title", entries.get(i).getValue());
            ch.put("startSeconds", start);
            ch.put("endSeconds", Math.max(start, end));
            chapters.add(ch);
        }
        return chapters;
    }

    private static String cleanChapterTitle(String raw) {
        if (raw == null) return "";
        String t = raw.trim();
        while (t.startsWith("-") || t.startsWith("–") || t.startsWith("—") || t.startsWith(":")) {
            t = t.substring(1).trim();
        }
        return t;
    }

    private static Long parseTimestampToSeconds(String ts) {
        if (ts == null) return null;
        String[] parts = ts.split(":");
        try {
            if (parts.length == 2) {
                return Long.parseLong(parts[0]) * 60L + Long.parseLong(parts[1]);
            } else if (parts.length == 3) {
                return Long.parseLong(parts[0]) * 3600L
                        + Long.parseLong(parts[1]) * 60L
                        + Long.parseLong(parts[2]);
            }
        } catch (NumberFormatException ignored) {
        }
        return null;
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

    // ── /proxy/stream?url=... ────────────────────────────────────────────────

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
                // Client aborted range request during seeking
            } finally {
                ex.close();
            }
            return;
        }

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

    // ── /proxy/image?url=... ─────────────────────────────────────────────────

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

        CachedAsset cached = IMAGE_CACHE.get(normalized);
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
                cached = new CachedAsset(ct, bytes);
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

    // ── /proxy/subtitle?url=... ──────────────────────────────────────────────

    private static void handleProxySubtitle(HttpExchange ex) throws IOException {
        if (handleCorsPreflight(ex)) return;

        String rawUrl = getQueryParam(ex.getRequestURI(), "url");
        if (rawUrl == null || rawUrl.isBlank()) {
            sendError(ex, 400, "Missing url parameter");
            return;
        }
        if (!isAllowedSubtitleHost(rawUrl)) {
            sendError(ex, 403, "Disallowed subtitle host");
            return;
        }

        CachedAsset cached = SUBTITLE_CACHE.get(rawUrl);
        if (cached == null) {
            okhttp3.Request req = new okhttp3.Request.Builder()
                    .url(rawUrl)
                    .header("User-Agent", DownloaderImpl.USER_AGENT)
                    .build();
            try (okhttp3.Response resp = DownloaderImpl.getInstance().getClient().newCall(req).execute()) {
                if (!resp.isSuccessful() || resp.body() == null) {
                    sendError(ex, resp.code(), "Subtitle fetch failed");
                    return;
                }
                byte[] bytes = resp.body().bytes();
                cached = new CachedAsset("text/vtt; charset=utf-8", bytes);
                SUBTITLE_CACHE.put(rawUrl, cached);
            }
        }

        addCorsHeaders(ex.getResponseHeaders());
        ex.getResponseHeaders().set("Content-Type", cached.contentType());
        ex.getResponseHeaders().set("Cache-Control", "public, max-age=3600");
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

    private static String toProxySubtitleUrl(String rawUrl) {
        return "http://127.0.0.1:" + serverPort + "/proxy/subtitle?url="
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

    private static String pickBestBannerUrl(List<Image> images) {
        if (images == null || images.isEmpty()) return null;
        Image best = null;
        for (Image img : images) {
            if (img == null || img.getUrl() == null) continue;
            String raw = img.getUrl().trim();
            if (raw.isEmpty()) continue;
            String norm = raw.startsWith("//") ? "https:" + raw : (raw.startsWith("http://") ? "https://" + raw.substring(7) : raw);
            if (!norm.startsWith("https://")) continue;
            if (best == null || img.getWidth() > best.getWidth()) {
                best = img;
            }
        }
        if (best == null) return null;
        String raw = best.getUrl().trim();
        return raw.startsWith("//") ? "https:" + raw : (raw.startsWith("http://") ? "https://" + raw.substring(7) : raw);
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

    private static boolean isAllowedSubtitleHost(String url) {
        try {
            URI u = URI.create(url);
            String host = u.getHost();
            if (host == null) return false;
            String h = host.toLowerCase(Locale.ROOT);
            return h.endsWith("youtube.com") || h.endsWith("video.google.com") || h.endsWith("googlevideo.com");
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
