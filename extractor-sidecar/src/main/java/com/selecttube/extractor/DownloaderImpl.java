package com.selecttube.extractor;

import okhttp3.OkHttpClient;
import okhttp3.RequestBody;
import okhttp3.ResponseBody;
import org.schabi.newpipe.extractor.downloader.Downloader;
import org.schabi.newpipe.extractor.downloader.Request;
import org.schabi.newpipe.extractor.downloader.Response;
import org.schabi.newpipe.extractor.exceptions.ReCaptchaException;

import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/**
 * OkHttp-backed Downloader for NewPipeExtractor (desktop port of Select-Tube Android DownloaderImpl).
 */
public final class DownloaderImpl extends Downloader {
    public static final String USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    + "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    private static volatile DownloaderImpl instance;
    private final OkHttpClient client;

    private DownloaderImpl() {
        this.client = new OkHttpClient.Builder()
                .connectTimeout(20, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .writeTimeout(20, TimeUnit.SECONDS)
                .followRedirects(true)
                .build();
    }

    public static DownloaderImpl getInstance() {
        if (instance == null) {
            synchronized (DownloaderImpl.class) {
                if (instance == null) {
                    instance = new DownloaderImpl();
                }
            }
        }
        return instance;
    }

    public OkHttpClient getClient() {
        return client;
    }

    @Override
    public Response execute(Request request) throws IOException, ReCaptchaException {
        final String httpMethod = request.httpMethod();
        final String url = request.url();
        final Map<String, List<String>> headers = request.headers();
        final byte[] dataToSend = request.dataToSend();

        RequestBody requestBody = null;
        if (dataToSend != null) {
            requestBody = RequestBody.create(dataToSend, null);
        } else if ("POST".equalsIgnoreCase(httpMethod)) {
            requestBody = RequestBody.create(new byte[0], null);
        }

        okhttp3.Request.Builder builder = new okhttp3.Request.Builder()
                .url(url)
                .method(httpMethod, requestBody);

        boolean hasUserAgent = false;
        for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
            String key = entry.getKey();
            if ("User-Agent".equalsIgnoreCase(key)) {
                hasUserAgent = true;
            }
            for (String value : entry.getValue()) {
                builder.addHeader(key, value);
            }
        }
        if (!hasUserAgent) {
            builder.header("User-Agent", USER_AGENT);
        }

        try (okhttp3.Response okResp = client.newCall(builder.build()).execute()) {
            if (okResp.code() == 429) {
                throw new ReCaptchaException("reCaptcha Challenge requested", url);
            }
            ResponseBody body = okResp.body();
            String bodyStr = body != null ? body.string() : "";
            return new Response(
                    okResp.code(),
                    okResp.message(),
                    okResp.headers().toMultimap(),
                    bodyStr,
                    okResp.request().url().toString()
            );
        }
    }
}
