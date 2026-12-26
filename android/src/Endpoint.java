package io.github.qqxx6661.onepic;

import java.net.URI;
import java.util.Locale;

/** Only connect to a service root. No implicit redirect, embedded credentials or query tokens. */
final class Endpoint {
    static final String DEMO = "https://demo.onepic.invalid";
    static final String INVALID = "请输入完整的服务地址，不含账号、密码、参数或子路径。";

    static String parse(String value) {
        String raw = value.trim();
        if (raw.isEmpty()) throw new IllegalArgumentException("请先填写 One Pic 的地址。");
        boolean implicit = !raw.contains("://");
        URI uri;
        try {
            uri = URI.create(implicit ? "https://" + raw : raw);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException(INVALID);
        }
        String host = uri.getHost();
        String scheme = uri.getScheme();
        int port = uri.getPort();
        if (host == null || scheme == null || uri.getRawUserInfo() != null ||
                uri.getRawQuery() != null || (!"".equals(uri.getRawPath()) && !"/".equals(uri.getRawPath())) ||
                host.contains("%") || host.endsWith(".") || host.equalsIgnoreCase("demo.onepic.invalid") ||
                port == 0 || port > 65535 ||
                !uri.getRawAuthority().equalsIgnoreCase(host + (port < 0 ? "" : ":" + port))) {
            throw new IllegalArgumentException(INVALID);
        }
        host = host.toLowerCase(Locale.ROOT);
        scheme = scheme.toLowerCase(Locale.ROOT);
        boolean lan = isPrivateIPv4(host);
        if (implicit && lan) {
            scheme = "http";
            if (port == -1) port = 4183;
        }
        if (scheme.equals("http") && !lan) {
            throw new IllegalArgumentException("HTTP 只支持局域网 IP 地址。使用域名或外部网络时请填写 HTTPS 地址。");
        }
        if (!scheme.equals("http") && !scheme.equals("https")) throw new IllegalArgumentException(INVALID);
        if (port == (scheme.equals("https") ? 443 : 80)) port = -1;
        return scheme + "://" + host + (port == -1 ? "" : ":" + port);
    }

    private static boolean isPrivateIPv4(String host) {
        String[] parts = host.split("[.]", -1);
        if (parts.length != 4) return false;
        for (String part : parts) {
            if (!part.matches("0|[1-9][0-9]{0,2}") || Integer.parseInt(part) > 255) return false;
        }
        int a = Integer.parseInt(parts[0]);
        int b = Integer.parseInt(parts[1]);
        return a == 10 || a == 127 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168);
    }

    static boolean allows(String origin, String url) {
        return url != null && (url.equals(origin) || url.startsWith(origin + "/"));
    }

    static boolean original(String origin, String url) {
        return !DEMO.equals(origin) && allows(origin, url)
                && url.substring(origin.length()).matches("/api/file/[0-9a-f]{64}");
    }
}
