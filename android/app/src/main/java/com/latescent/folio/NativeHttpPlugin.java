package com.latescent.folio;

import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.Headers;
import okhttp3.MediaType;
import okhttp3.MultipartBody;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okhttp3.internal.http.HttpMethod;

/**
 * 原生 HTTP 插件（基于 OkHttp 4，Apache-2.0）：
 * - 彻底绕开 WebView CORS 限制
 * - 支持 WebDAV PROPFIND / MKCOL 等扩展方法
 * - 连接超时 30s，读/写/总超时默认 >= 180s
 * - 所有状态码（含 207 / 400 / 401 / 402 / 429 / 5xx）及响应体原样透传给前端
 * - 大文件请求（file / multipart file）直接流式读取磁盘，大二进制响应落盘 Cache 防 OOM
 */
@CapacitorPlugin(name = "NativeHttp")
public class NativeHttpPlugin extends Plugin {
    private static final long CONNECT_TIMEOUT_MS = 30_000L;
    private static final long DEFAULT_IO_TIMEOUT_MS = 180_000L;
    private static final long BINARY_SPILL_THRESHOLD_BYTES = 1024L * 1024L;
    private final ConcurrentHashMap<String, Call> activeStreams = new ConcurrentHashMap<>();

    private final OkHttpClient baseClient = new OkHttpClient.Builder()
            .connectTimeout(CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .readTimeout(DEFAULT_IO_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .writeTimeout(DEFAULT_IO_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .callTimeout(DEFAULT_IO_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .retryOnConnectionFailure(false)
            .build();

    @PluginMethod
    public void request(PluginCall call) {
        String url = call.getString("url", "");
        String method = call.getString("method", "GET").toUpperCase();
        if (url == null || url.trim().isEmpty()) {
            call.reject("请求 URL 不能为空");
            return;
        }

        long requestedTimeout = call.getLong("timeoutMs", DEFAULT_IO_TIMEOUT_MS);
        long effectiveTimeout = Math.max(requestedTimeout, DEFAULT_IO_TIMEOUT_MS);

        OkHttpClient client = baseClient.newBuilder()
                .connectTimeout(CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
                .readTimeout(effectiveTimeout, TimeUnit.MILLISECONDS)
                .writeTimeout(effectiveTimeout, TimeUnit.MILLISECONDS)
                .callTimeout(effectiveTimeout + 15_000L, TimeUnit.MILLISECONDS)
                .build();

        Request.Builder reqBuilder = new Request.Builder().url(url);

        JSObject headersObj = call.getObject("headers", new JSObject());
        String bodyType = call.getString("bodyType", "none");
        if (headersObj != null) {
            Iterator<String> keys = headersObj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String v = headersObj.getString(k);
                if (v == null) continue;
                if ("multipart".equals(bodyType) && "content-type".equalsIgnoreCase(k)) {
                    // 交由 OkHttp MultipartBody 自动生成 boundary
                    continue;
                }
                reqBuilder.header(k, v);
            }
        }

        RequestBody requestBody = null;
        try {
            if ("text".equals(bodyType)) {
                String text = call.getString("body", "");
                String ct = call.getString("contentType", "text/plain; charset=utf-8");
                requestBody = RequestBody.create(text != null ? text : "", MediaType.parse(ct));
            } else if ("base64".equals(bodyType)) {
                String b64 = call.getString("body", "");
                String ct = call.getString("contentType", "application/octet-stream");
                byte[] data = b64 != null && !b64.isEmpty() ? Base64.decode(b64, Base64.DEFAULT) : new byte[0];
                requestBody = RequestBody.create(data, MediaType.parse(ct));
            } else if ("file".equals(bodyType)) {
                String filePath = call.getString("body", "");
                String ct = call.getString("contentType", "application/octet-stream");
                File f = new File(filePath);
                if (!f.exists()) {
                    call.reject("临时上传文件不存在：" + filePath);
                    return;
                }
                requestBody = RequestBody.create(f, MediaType.parse(ct));
            } else if ("multipart".equals(bodyType)) {
                MultipartBody.Builder mp = new MultipartBody.Builder().setType(MultipartBody.FORM);
                JSArray parts = call.getArray("parts", new JSArray());
                for (int i = 0; i < parts.length(); i++) {
                    JSObject part = JSObject.fromJSONObject(parts.getJSONObject(i));
                    String name = part.getString("name", "file");
                    String kind = part.getString("kind", "text");
                    String val = part.getString("value", "");
                    if ("text".equals(kind)) {
                        mp.addFormDataPart(name, val);
                    } else if ("file".equals(kind)) {
                        String fileName = part.getString("fileName", "upload.bin");
                        String ct = part.getString("contentType", "application/octet-stream");
                        File f = new File(val);
                        if (!f.exists()) {
                            call.reject("Multipart 临时文件不存在：" + val);
                            return;
                        }
                        mp.addFormDataPart(name, fileName, RequestBody.create(f, MediaType.parse(ct)));
                    } else if ("base64".equals(kind)) {
                        String fileName = part.getString("fileName", "upload.bin");
                        String ct = part.getString("contentType", "application/octet-stream");
                        byte[] bytes = Base64.decode(val, Base64.DEFAULT);
                        mp.addFormDataPart(name, fileName, RequestBody.create(bytes, MediaType.parse(ct)));
                    }
                }
                requestBody = mp.build();
            } else if (HttpMethod.requiresRequestBody(method)) {
                requestBody = RequestBody.create(new byte[0], null);
            }
        } catch (Exception ex) {
            call.reject("构造原生请求体失败：" + ex.getMessage());
            return;
        }

        // PROPFIND / MKCOL / PUT / POST 等均直接传入 OkHttp
        reqBuilder.method(method, requestBody);
        String responseType = call.getString("responseType", "auto");

        Call httpCall = client.newCall(reqBuilder.build());
        new Thread(() -> {
            try (Response response = httpCall.execute()) {
                JSObject result = new JSObject();
                result.put("status", response.code());
                result.put("statusText", response.message() != null ? response.message() : "");

                JSObject respHeaders = new JSObject();
                Headers okHeaders = response.headers();
                for (int i = 0; i < okHeaders.size(); i++) {
                    respHeaders.put(okHeaders.name(i), okHeaders.value(i));
                }
                result.put("headers", respHeaders);

                ResponseBody rb = response.body();
                if (rb == null || response.code() == 204 || response.code() == 205 || response.code() == 304) {
                    result.put("bodyText", "");
                    call.resolve(result);
                    return;
                }

                String contentType = response.header("Content-Type", "");
                boolean isBinary = "binary".equals(responseType)
                        || (contentType != null && (contentType.contains("application/zip")
                        || contentType.contains("application/octet-stream")
                        || contentType.contains("application/pdf")
                        || contentType.startsWith("image/")
                        || contentType.startsWith("audio/")));

                if (isBinary) {
                    long contentLength = rb.contentLength();
                    if (contentLength > BINARY_SPILL_THRESHOLD_BYTES || contentLength < 0) {
                        File tmpDir = new File(getContext().getCacheDir(), "http_tmp");
                        if (!tmpDir.exists()) tmpDir.mkdirs();
                        File outFile = new File(tmpDir, "resp_" + System.currentTimeMillis() + ".bin");
                        try (InputStream in = rb.byteStream(); FileOutputStream out = new FileOutputStream(outFile)) {
                            byte[] buf = new byte[16384];
                            int read;
                            while ((read = in.read(buf)) != -1) {
                                out.write(buf, 0, read);
                            }
                        }
                        result.put("responseFilePath", outFile.getAbsolutePath());
                    } else {
                        byte[] bytes = rb.bytes();
                        result.put("bodyBase64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                    }
                } else {
                    result.put("bodyText", rb.string());
                }

                call.resolve(result);
            } catch (IOException ioEx) {
                String msg = ioEx.getMessage() != null ? ioEx.getMessage() : ioEx.getClass().getSimpleName();
                call.reject("原生网络请求异常：" + msg, ioEx);
            } catch (Exception ex) {
                call.reject("原生网络请求失败：" + ex.getMessage(), ex);
            }
        }).start();
    }

    /**
     * SSE 流式推送（支持逐行推送 text/event-stream 与主动 cancelStream 中断）：
     * 事件名：nativeHttpStream
     * 类型：open | line | non_stream_body | http_error | aborted | error | done
     */
    @PluginMethod
    public void startStream(PluginCall call) {
        String streamId = call.getString("streamId", "");
        String url = call.getString("url", "");
        String method = call.getString("method", "POST").toUpperCase();
        if (streamId == null || streamId.trim().isEmpty() || url == null || url.trim().isEmpty()) {
            call.reject("streamId 与 url 不能为空");
            return;
        }

        long requestedTimeout = call.getLong("timeoutMs", DEFAULT_IO_TIMEOUT_MS);
        long effectiveTimeout = Math.max(requestedTimeout, DEFAULT_IO_TIMEOUT_MS);

        OkHttpClient client = baseClient.newBuilder()
                .connectTimeout(CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
                .readTimeout(effectiveTimeout, TimeUnit.MILLISECONDS)
                .writeTimeout(effectiveTimeout, TimeUnit.MILLISECONDS)
                .callTimeout(0, TimeUnit.MILLISECONDS)
                .retryOnConnectionFailure(false)
                .build();

        Request.Builder reqBuilder = new Request.Builder().url(url);
        boolean hasAccept = false;
        boolean hasCacheControl = false;
        JSObject headersObj = call.getObject("headers", new JSObject());
        if (headersObj != null) {
            Iterator<String> keys = headersObj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String v = headersObj.getString(k);
                if (v == null) continue;
                if ("accept".equalsIgnoreCase(k)) hasAccept = true;
                if ("cache-control".equalsIgnoreCase(k)) hasCacheControl = true;
                reqBuilder.header(k, v);
            }
        }
        if (!hasAccept) reqBuilder.header("Accept", "text/event-stream");
        if (!hasCacheControl) reqBuilder.header("Cache-Control", "no-cache");

        String body = call.getString("body", "");
        String contentType = call.getString("contentType", "application/json; charset=utf-8");
        RequestBody requestBody = HttpMethod.requiresRequestBody(method)
                ? RequestBody.create(body != null ? body : "", MediaType.parse(contentType))
                : null;
        reqBuilder.method(method, requestBody);

        final Call httpCall = client.newCall(reqBuilder.build());
        activeStreams.put(streamId, httpCall);

        JSObject ack = new JSObject();
        ack.put("streamId", streamId);
        call.resolve(ack);

        new Thread(() -> {
            try (Response response = httpCall.execute()) {
                int code = response.code();
                String respContentType = response.header("Content-Type", "");
                JSObject respHeaders = new JSObject();
                Headers okHeaders = response.headers();
                for (int i = 0; i < okHeaders.size(); i++) {
                    respHeaders.put(okHeaders.name(i), okHeaders.value(i));
                }

                ResponseBody rb = response.body();
                if (!response.isSuccessful()) {
                    JSObject errEvt = new JSObject();
                    errEvt.put("streamId", streamId);
                    errEvt.put("type", "http_error");
                    errEvt.put("status", code);
                    errEvt.put("statusText", response.message() != null ? response.message() : "");
                    errEvt.put("headers", respHeaders);
                    errEvt.put("bodyText", rb != null ? rb.string() : "");
                    notifyListeners("nativeHttpStream", errEvt);
                    return;
                }

                if (rb == null) {
                    JSObject doneEvt = new JSObject();
                    doneEvt.put("streamId", streamId);
                    doneEvt.put("type", "done");
                    notifyListeners("nativeHttpStream", doneEvt);
                    return;
                }

                boolean isSse = respContentType != null
                        && respContentType.toLowerCase().contains("text/event-stream");
                if (!isSse) {
                    JSObject bodyEvt = new JSObject();
                    bodyEvt.put("streamId", streamId);
                    bodyEvt.put("type", "non_stream_body");
                    bodyEvt.put("status", code);
                    bodyEvt.put("contentType", respContentType != null ? respContentType : "");
                    bodyEvt.put("bodyText", rb.string());
                    notifyListeners("nativeHttpStream", bodyEvt);

                    JSObject doneEvt = new JSObject();
                    doneEvt.put("streamId", streamId);
                    doneEvt.put("type", "done");
                    notifyListeners("nativeHttpStream", doneEvt);
                    return;
                }

                JSObject openEvt = new JSObject();
                openEvt.put("streamId", streamId);
                openEvt.put("type", "open");
                openEvt.put("status", code);
                notifyListeners("nativeHttpStream", openEvt);

                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(rb.byteStream(), StandardCharsets.UTF_8)
                )) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        if (httpCall.isCanceled()) {
                            JSObject abortEvt = new JSObject();
                            abortEvt.put("streamId", streamId);
                            abortEvt.put("type", "aborted");
                            notifyListeners("nativeHttpStream", abortEvt);
                            return;
                        }
                        if (!line.isEmpty()) {
                            JSObject lineEvt = new JSObject();
                            lineEvt.put("streamId", streamId);
                            lineEvt.put("type", "line");
                            lineEvt.put("line", line);
                            notifyListeners("nativeHttpStream", lineEvt);
                        }
                    }
                }

                JSObject doneEvt = new JSObject();
                doneEvt.put("streamId", streamId);
                doneEvt.put("type", "done");
                notifyListeners("nativeHttpStream", doneEvt);
            } catch (IOException ioEx) {
                JSObject evt = new JSObject();
                evt.put("streamId", streamId);
                if (httpCall.isCanceled()) {
                    evt.put("type", "aborted");
                } else {
                    String msg = ioEx.getMessage() != null ? ioEx.getMessage() : ioEx.getClass().getSimpleName();
                    evt.put("type", "error");
                    evt.put("message", msg);
                }
                notifyListeners("nativeHttpStream", evt);
            } catch (Exception ex) {
                JSObject evt = new JSObject();
                evt.put("streamId", streamId);
                evt.put("type", httpCall.isCanceled() ? "aborted" : "error");
                if (!httpCall.isCanceled()) {
                    evt.put("message", ex.getMessage() != null ? ex.getMessage() : "流式请求失败");
                }
                notifyListeners("nativeHttpStream", evt);
            } finally {
                activeStreams.remove(streamId);
            }
        }).start();
    }

    @PluginMethod
    public void cancelStream(PluginCall call) {
        String streamId = call.getString("streamId", "");
        if (streamId != null && !streamId.isEmpty()) {
            Call active = activeStreams.remove(streamId);
            if (active != null) {
                active.cancel();
            }
        }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        for (Call active : activeStreams.values()) {
            try {
                active.cancel();
            } catch (Exception ignored) {
                // 忽略退出时取消异常
            }
        }
        activeStreams.clear();
        super.handleOnDestroy();
    }
}
