package io.github.qqxx6661.onepic;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import java.io.IOException;
import java.io.InputStream;
import java.util.Scanner;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private final ExecutorService io = Executors.newFixedThreadPool(2);
    private SharedPreferences prefs;
    private Transfers transfers;
    private FrameLayout root;
    private EditText address;
    private TextView status;
    private Button connect;
    private WebView gallery;
    private View loading;
    private ProgressBar progress;
    private View fullscreen;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private String origin, backScript, mobileScript;
    private int generation;
    private boolean checking, confirming;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("connection", MODE_PRIVATE);
        transfers = new Transfers(this, io);
        backScript = script("back.js");
        mobileScript = script("mobile.js");
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.paper));
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                android.graphics.Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 33)
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::back);
        String saved = prefs.getString("origin", "");
        form(saved, "");
        if (!saved.isEmpty()) {
            try {
                if (Endpoint.parse(saved).equals(saved)) check(saved);
            } catch (IllegalArgumentException ignored) { }
        }
    }

    private String script(String file) {
        try (InputStream in = getAssets().open(file); Scanner reader = new Scanner(in, "UTF-8")) {
            return reader.useDelimiter("\\A").next();
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private void form(String value, String problem) {
        generation++;
        disposeWeb();
        origin = null;
        root.removeAllViews();
        getLayoutInflater().inflate(R.layout.connect, root, true);
        root.findViewById(R.id.cover).setClipToOutline(true);
        View column = root.findViewById(R.id.column);
        root.getChildAt(0).addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            int pad = Math.max(dp(24), (r - l - dp(450)) / 2);
            if (pad != column.getPaddingLeft()) column.setPadding(pad, dp(24), pad, dp(24));
        });
        address = root.findViewById(R.id.server);
        address.setText(value);
        address.setSelection(value.length());
        status = root.findViewById(R.id.status);
        connect = root.findViewById(R.id.connect);
        connect.setOnClickListener(v -> submit());
        address.setOnEditorActionListener((v, action, event) -> {
            if (event == null || event.getAction() == android.view.KeyEvent.ACTION_UP) submit();
            return true;
        });
        root.findViewById(R.id.demo).setOnClickListener(v -> show(Endpoint.DEMO));
        report(false, problem);
    }

    private void report(boolean busy, String text) {
        checking = busy;
        address.setEnabled(!busy);
        connect.setEnabled(!busy);
        connect.setText(busy ? "正在连接…" : "连接图库");
        status.setText(text);
        status.setVisibility(text.isEmpty() ? View.GONE : View.VISIBLE);
    }

    private void submit() {
        if (checking || confirming) return;
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(address.getWindowToken(), 0);
        final String server;
        try {
            server = Endpoint.parse(address.getText().toString());
        } catch (IllegalArgumentException e) {
            report(false, e.getMessage());
            return;
        }
        address.setText(server);
        if (server.startsWith("http://") && !server.equals(prefs.getString("origin", ""))) {
            confirming = true;
            new AlertDialog.Builder(this).setOnDismissListener(dialog -> confirming = false)
                .setTitle("仅在可信的家庭网络中连接")
                .setMessage(server + "\n\nHTTP 不会加密账号、密码和照片。请确认地址属于你的 NAS。")
                .setPositiveButton("确认连接", (d, w) -> check(server))
                .setNegativeButton("取消", null).show();
        } else check(server);
    }

    private void check(String server) {
        int task = ++generation;
        report(true, "");
        io.execute(() -> {
            String problem = Connection.problem(server);
            runOnUiThread(() -> {
                if (task != generation || isFinishing()) return;
                report(false, problem == null ? "" : problem);
                if (problem != null) return;
                if (server.equals(prefs.getString("origin", ""))) show(server);
                else {
                    // Cookies are shared by ports on the same host. Clear before every switch.
                    report(true, "");
                    clearSession(() -> {
                        if (task != generation || isFinishing()) return;
                        prefs.edit().putString("origin", server).apply();
                        show(server);
                    });
                }
            });
        });
    }

    private void clearSession(Runnable after) {
        WebStorage.getInstance().deleteAllData();
        CookieManager manager = CookieManager.getInstance();
        manager.removeAllCookies(ignored -> {
            manager.flush();
            after.run();
        });
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void show(String server) {
        generation++;
        checking = false;
        disposeWeb();
        origin = server;
        boolean demo = server.equals(Endpoint.DEMO);
        WebView web = new WebView(this);
        gallery = web;
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(!demo);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setBackgroundColor(getColor(R.color.paper));
        web.setWebViewClient(new GalleryClient(this, server));
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<android.net.Uri[]> callback,
                                                       FileChooserParams params) {
                if (view != gallery || demo || !Endpoint.allows(server, view.getUrl())) callback.onReceiveValue(null);
                else transfers.pick(callback, params);
                return true;
            }

            @Override public void onShowCustomView(View view, CustomViewCallback callback) {
                if (fullscreen != null || gallery != web) { callback.onCustomViewHidden(); return; }
                fullscreen = view;
                fullscreenCallback = callback;
                view.setBackgroundColor(Color.BLACK);
                root.addView(view, new FrameLayout.LayoutParams(-1, -1));
            }

            @Override public void onHideCustomView() { closeVideo(); }

            @Override public void onProgressChanged(WebView view, int percent) {
                if (view == gallery && progress != null) progress.setProgress(percent);
            }
        });
        web.setDownloadListener((url, userAgent, disposition, type, size) -> {
            if (gallery == web) download(url, type);
        });
        root.removeAllViews();
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        loading = getLayoutInflater().inflate(R.layout.loading, root, false);
        progress = loading.findViewById(R.id.loading_progress);
        TextView label = loading.findViewById(R.id.loading_title);
        label.setText(demo ? "正在打开离线示例图库…" : "正在打开图库…");
        loading.findViewById(R.id.loading_cancel).setOnClickListener(v -> cancelLoading());
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        root.addView(loading);
        web.loadUrl(server + "/");
        root.postDelayed(() -> {
            if (gallery != web || loading == null) return;
            android.content.pm.PackageInfo provider = WebView.getCurrentWebViewPackage();
            String version = provider == null ? "" : "（WebView " + provider.versionName + "）";
            failed(web, (demo ? "离线示例" : "图库") + "未能显示" + version
                    + "。请更新 Android System WebView 或 Chrome 后重试。"
                    + (demo ? "" : "也可在手机浏览器打开相同地址。"));
        }, demo ? 18000 : 25000);
    }

    private void cancelLoading() {
        form(Endpoint.DEMO.equals(origin) ? prefs.getString("origin", "") : origin, "");
    }

    void download(String url, String mime) {
        if (Endpoint.DEMO.equals(origin)) {
            Toast.makeText(this, "示例图库不提供原件下载", Toast.LENGTH_SHORT).show();
        } else if (origin != null) transfers.download(origin, url, mime);
    }

    void failed(WebView web, String reason) {
        root.post(() -> {
            if (web == gallery) form(Endpoint.DEMO.equals(origin) ? prefs.getString("origin", "") : origin, reason);
        });
    }

    void ready(WebView web) {
        if (gallery != web) return;
        if (!Endpoint.DEMO.equals(origin)) web.evaluateJavascript(mobileScript, null);
        if (loading != null) checkRendered(web);
    }

    // onPageFinished can also fire for a blank document after a parse error.
    // Wait for actual, visible gallery pixels before removing the native fallback.
    private void checkRendered(WebView web) {
        if (gallery != web || loading == null) return;
        String test = Endpoint.DEMO.equals(origin)
                ? "(function(){var img=document.querySelector('.photos .openTile img');"
                    + "return !!(img && img.naturalWidth && img.clientWidth && img.clientHeight)})()"
                : "!!document.querySelector('#root main, #root .login')";
        web.evaluateJavascript(test, result -> {
            if (gallery != web || loading == null) return;
            if (!"true".equals(result)) {
                web.postDelayed(() -> checkRendered(web), 250);
                return;
            }
            web.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                @Override public void onComplete(long requestId) {
                    if (gallery != web || loading == null) return;
                    root.removeView(loading);
                    web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
                    progress = null;
                    loading = null;
                }
            });
        });
    }

    private void closeVideo() {
        if (fullscreen == null) return;
        root.removeView(fullscreen);
        fullscreen = null;
        WebChromeClient.CustomViewCallback callback = fullscreenCallback;
        fullscreenCallback = null;
        callback.onCustomViewHidden();
    }

    private void disposeWeb() {
        closeVideo();
        transfers.cancel();
        if (gallery == null) return;
        WebView web = gallery;
        gallery = null;
        loading = null;
        progress = null;
        root.removeView(web);
        web.destroy();
    }

    @Override public void onBackPressed() { back(); }

    private void back() {
        if (fullscreen != null) { closeVideo(); return; }
        WebView web = gallery;
        if (web == null) {
            if (checking) { generation++; report(false, "已取消连接"); }
            else finish();
            return;
        }
        if (loading != null) { cancelLoading(); return; }
        web.evaluateJavascript(backScript, result -> {
            if (gallery != web || "true".equals(result) || isFinishing()) return;
            if (Endpoint.DEMO.equals(origin)) { form(prefs.getString("origin", ""), ""); return; }
            new AlertDialog.Builder(this).setTitle("One Pic").setMessage(origin)
                .setPositiveButton("退出应用", (d, w) -> finish())
                .setNeutralButton("切换服务器", (d, w) -> {
                    String previous = origin;
                    prefs.edit().remove("origin").apply();
                    form(previous, "");
                    report(true, "");
                    int task = generation;
                    clearSession(() -> { if (task == generation) report(false, "已清除本机登录状态"); });
                })
                .setNegativeButton("取消", null).show();
        });
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        transfers.result(request, result == RESULT_OK ? data : null);
    }

    @Override protected void onPause() {
        if (gallery != null) {
            gallery.onPause();
            CookieManager.getInstance().flush();
        }
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (gallery != null) gallery.onResume();
    }

    @Override protected void onDestroy() {
        generation++;
        disposeWeb();
        io.shutdown();
        super.onDestroy();
    }
}
