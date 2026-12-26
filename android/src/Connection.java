package io.github.qqxx6661.onepic;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import javax.net.ssl.SSLException;
import org.json.JSONException;
import org.json.JSONObject;

final class Connection {
    static HttpURLConnection open(String url) throws IOException {
        HttpURLConnection request = (HttpURLConnection) new URL(url).openConnection();
        request.setInstanceFollowRedirects(false);
        request.setUseCaches(false);
        request.setConnectTimeout(6000);
        request.setReadTimeout(12000);
        return request;
    }

    // Probe without credentials. A browser can otherwise mistake a router login page for the NAS.
    static String problem(String origin) {
        HttpURLConnection request = null;
        String invalid = "这个地址没有返回 One Pic 服务。请检查端口，填入打开图库时的完整地址。";
        try {
            request = open(origin + "/api/auth");
            int code = request.getResponseCode();
            if (code == 403) return "这个地址未获服务器授权。请核对 One Pic 配置的地址和端口。";
            if (code / 100 == 3) return "地址发生了跳转，请直接填写最终的 One Pic 服务地址。";
            String type = request.getContentType();
            if (code != 200 || type == null || !type.startsWith("application/json")) return invalid;
            ByteArrayOutputStream body = new ByteArrayOutputStream();
            try (InputStream in = request.getInputStream()) {
                byte[] buffer = new byte[1024];
                for (int n; (n = in.read(buffer)) >= 0; ) {
                    if (body.size() + n > 16384) return invalid;
                    body.write(buffer, 0, n);
                }
            }
            JSONObject profile = new JSONObject(body.toString("UTF-8"));
            if (!profile.has("user") || !profile.optString("phase").matches("login|migration|setup|claim")) return invalid;
            return null;
        } catch (SSLException e) {
            return "HTTPS 证书或连接校验失败，请检查地址和服务器证书。";
        } catch (JSONException e) {
            return invalid;
        } catch (IOException | RuntimeException e) {
            return "连接失败。请确认手机能访问 NAS，并检查端口和 Wi-Fi。";
        } finally {
            if (request != null) request.disconnect();
        }
    }
}
