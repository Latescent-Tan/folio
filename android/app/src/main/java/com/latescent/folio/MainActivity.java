package com.latescent.folio;

import android.Manifest;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.Window;
import android.webkit.PermissionRequest;
import android.webkit.WebSettings;
import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import java.util.ArrayList;
import java.util.List;

/**
 * Folio 主 Activity：
 * 1. 注册自定义 OkHttp 4 原生网络插件 NativeHttpPlugin 与系统栏/安全区同步插件 SystemBarsPlugin
 * 2. 启用边到边沉浸布局 + WindowInsetsCompat（systemBars / displayCutout / tappableElement / IME），
 *    实时换算 CSS dp 注入 :root --native-safe-* 与 data-nav-mode="gesture"|"buttons"
 * 3. 接管 WebChromeClient.onPermissionRequest，正确串联安卓运行时权限与 WebView 麦克风/相机放行
 */
public class MainActivity extends BridgeActivity {
    private static final int REQ_MEDIA_PERMISSIONS = 9021;
    // 标准安卓手写笔按键整型常量（兼容任意 compileSdk，不打断普通返回键/输入法按键）
    private static final int KEYCODE_STYLUS_BUTTON_PRIMARY = 308;
    private static final int KEYCODE_STYLUS_BUTTON_SECONDARY = 309;
    private static final int KEYCODE_STYLUS_BUTTON_TERTIARY = 310;
    private static final int KEYCODE_STYLUS_BUTTON_TAIL = 311;
    private PermissionRequest pendingWebPermissionRequest = null;
    private long lastStylusToggleMs = 0L;

    // 缓存最新一次安全区（供 SystemBarsPlugin.getInsets 首帧主动查询，避免冷启动竞态）
    public volatile int lastTopDp = 0;
    public volatile int lastBottomDp = 0;
    public volatile int lastLeftDp = 0;
    public volatile int lastRightDp = 0;
    public volatile int lastImeBottomDp = 0;
    public volatile String lastNavMode = "gesture";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativeHttpPlugin.class);
        registerPlugin(SystemBarsPlugin.class);
        super.onCreate(savedInstanceState);

        int nightModeFlags = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        boolean isSystemDark = nightModeFlags == Configuration.UI_MODE_NIGHT_YES;
        int initColor = Color.parseColor(isSystemDark ? "#131314" : "#FFFFFF");

        try {
            Window window = getWindow();
            if (window != null) {
                WindowCompat.setDecorFitsSystemWindows(window, false);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    window.setNavigationBarContrastEnforced(false);
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    window.setStatusBarColor(Color.TRANSPARENT);
                    window.setNavigationBarColor(Color.TRANSPARENT);
                } else {
                    window.setStatusBarColor(initColor);
                    window.setNavigationBarColor(initColor);
                }
                View decor = window.getDecorView();
                WindowInsetsControllerCompat controller = new WindowInsetsControllerCompat(window, decor);
                controller.setAppearanceLightStatusBars(!isSystemDark);
                controller.setAppearanceLightNavigationBars(!isSystemDark);
                setupInsetsListener(decor);
            }
        } catch (Exception ignored) {
            // 忽略旧版本差异
        }

        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().setBackgroundColor(initColor);
            WebSettings settings = this.bridge.getWebView().getSettings();
            if (settings != null) {
                settings.setDomStorageEnabled(true);
                settings.setDatabaseEnabled(true);
            }
            this.bridge.getWebView().setWebChromeClient(new BridgeWebChromeClient(this.bridge) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    runOnUiThread(() -> handleWebPermissionRequest(request));
                }
            });
        }
    }

    private void setupInsetsListener(View decor) {
        ViewCompat.setOnApplyWindowInsetsListener(decor, (view, windowInsets) -> {
            updateInsetsFromWindow(windowInsets);
            // 返回 CONSUMED，避免系统再给原生父容器叠加 padding 产生双重黑边
            return WindowInsetsCompat.CONSUMED;
        });
        ViewCompat.requestApplyInsets(decor);
    }

    public void updateInsetsFromWindow(WindowInsetsCompat windowInsets) {
        if (windowInsets == null) return;
        float density = getResources().getDisplayMetrics().density;
        if (density <= 0f) density = 1f;

        Insets sysBars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
        Insets cutout = windowInsets.getInsets(WindowInsetsCompat.Type.displayCutout());
        Insets tappable = windowInsets.getInsets(WindowInsetsCompat.Type.tappableElement());
        Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());

        int rawTop = Math.max(sysBars.top, cutout.top);
        int rawBottom = Math.max(sysBars.bottom, cutout.bottom);
        int rawLeft = Math.max(sysBars.left, cutout.left);
        int rawRight = Math.max(sysBars.right, cutout.right);
        int rawIme = Math.max(0, ime.bottom - rawBottom);

        int topDp = Math.round(rawTop / density);
        int bottomDp = Math.round(rawBottom / density);
        int leftDp = Math.round(rawLeft / density);
        int rightDp = Math.round(rawRight / density);
        int imeBottomDp = Math.round(rawIme / density);

        boolean hasTappable = (tappable.bottom > 0 || tappable.left > 0 || tappable.right > 0);
        boolean isButtons = hasTappable || bottomDp >= 36 || leftDp >= 36 || rightDp >= 36;
        String navMode = isButtons ? "buttons" : "gesture";

        lastTopDp = topDp;
        lastBottomDp = bottomDp;
        lastLeftDp = leftDp;
        lastRightDp = rightDp;
        lastImeBottomDp = imeBottomDp;
        lastNavMode = navMode;

        pushInsetsToWebView(topDp, bottomDp, leftDp, rightDp, imeBottomDp, navMode);
    }

    private void pushInsetsToWebView(
            final int topDp,
            final int bottomDp,
            final int leftDp,
            final int rightDp,
            final int imeBottomDp,
            final String navMode
    ) {
        if (this.bridge == null || this.bridge.getWebView() == null) return;
        final String js =
                "(function(){try{"
                        + "var p={top:" + topDp + ",bottom:" + bottomDp
                        + ",left:" + leftDp + ",right:" + rightDp
                        + ",imeBottom:" + imeBottomDp
                        + ",navMode:'" + navMode + "'};"
                        + "if(window.__applyNativeInsets){window.__applyNativeInsets(p);}else{"
                        + "var r=document.documentElement;"
                        + "if(r){r.style.setProperty('--native-safe-top',p.top+'px');"
                        + "r.style.setProperty('--native-safe-bottom',p.bottom+'px');"
                        + "r.style.setProperty('--native-safe-left',p.left+'px');"
                        + "r.style.setProperty('--native-safe-right',p.right+'px');"
                        + "r.style.setProperty('--native-ime-bottom',p.imeBottom+'px');"
                        + "r.dataset.navMode=p.navMode;}}"
                        + "}catch(e){}})();";
        runOnUiThread(() -> {
            if (this.bridge != null && this.bridge.getWebView() != null) {
                this.bridge.getWebView().evaluateJavascript(js, null);
            }
        });
    }

    private void pushStylusEventToWebView(final String action, final int keyCode, final String source) {
        if (this.bridge == null || this.bridge.getWebView() == null) return;
        final long now = System.currentTimeMillis();
        final String js =
                "(function(){try{"
                        + "if(window.__onNativeStylusEvent){"
                        + "window.__onNativeStylusEvent({action:'" + action + "',keyCode:" + keyCode
                        + ",source:'" + source + "',timestamp:" + now + "});"
                        + "}}catch(e){}})();";
        runOnUiThread(() -> {
            if (this.bridge != null && this.bridge.getWebView() != null) {
                this.bridge.getWebView().evaluateJavascript(js, null);
            }
        });
    }

    private void emitDebouncedStylusToggle(final int keyCode, final String source) {
        long elapsed = SystemClock.uptimeMillis();
        if (elapsed - lastStylusToggleMs < 250L) return;
        lastStylusToggleMs = elapsed;
        pushStylusEventToWebView("toggle_eraser", keyCode, source);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event != null && event.getAction() == KeyEvent.ACTION_DOWN) {
            int code = event.getKeyCode();
            if (code == KEYCODE_STYLUS_BUTTON_PRIMARY
                    || code == KEYCODE_STYLUS_BUTTON_SECONDARY
                    || code == KEYCODE_STYLUS_BUTTON_TERTIARY
                    || code == KEYCODE_STYLUS_BUTTON_TAIL) {
                emitDebouncedStylusToggle(code, "key_event");
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent event) {
        if (event != null && event.getActionMasked() == MotionEvent.ACTION_BUTTON_PRESS) {
            int btn = event.getActionButton();
            if (btn == MotionEvent.BUTTON_STYLUS_PRIMARY
                    || btn == MotionEvent.BUTTON_STYLUS_SECONDARY) {
                emitDebouncedStylusToggle(btn, "motion_button");
            }
        }
        return super.dispatchGenericMotionEvent(event);
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        if (event != null) {
            int action = event.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN && event.getPointerCount() > 0) {
                if (event.getToolType(0) == MotionEvent.TOOL_TYPE_ERASER) {
                    emitDebouncedStylusToggle(MotionEvent.TOOL_TYPE_ERASER, "tool_eraser");
                }
            } else if (action == MotionEvent.ACTION_BUTTON_PRESS) {
                int btn = event.getActionButton();
                if (btn == MotionEvent.BUTTON_STYLUS_PRIMARY
                        || btn == MotionEvent.BUTTON_STYLUS_SECONDARY) {
                    emitDebouncedStylusToggle(btn, "touch_button");
                }
            }
        }
        return super.dispatchTouchEvent(event);
    }

    @Override
    public void onResume() {
        super.onResume();
        try {
            Window window = getWindow();
            if (window != null) {
                View decor = window.getDecorView();
                ViewCompat.requestApplyInsets(decor);
                WindowInsetsCompat rootInsets = ViewCompat.getRootWindowInsets(decor);
                if (rootInsets != null) {
                    updateInsetsFromWindow(rootInsets);
                }
            }
        } catch (Exception ignored) {
            // 忽略
        }
    }

    @Override
    public void onConfigurationChanged(@NonNull Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        try {
            Window window = getWindow();
            if (window != null) {
                View decor = window.getDecorView();
                decor.post(() -> {
                    ViewCompat.requestApplyInsets(decor);
                    WindowInsetsCompat rootInsets = ViewCompat.getRootWindowInsets(decor);
                    if (rootInsets != null) {
                        updateInsetsFromWindow(rootInsets);
                    }
                });
            }
        } catch (Exception ignored) {
            // 忽略
        }
    }

    private void handleWebPermissionRequest(PermissionRequest request) {
        List<String> neededAndroidPerms = new ArrayList<>();
        for (String res : request.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                        != PackageManager.PERMISSION_GRANTED) {
                    neededAndroidPerms.add(Manifest.permission.RECORD_AUDIO);
                }
            } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                        != PackageManager.PERMISSION_GRANTED) {
                    neededAndroidPerms.add(Manifest.permission.CAMERA);
                }
            }
        }

        if (neededAndroidPerms.isEmpty()) {
            request.grant(request.getResources());
            return;
        }

        if (pendingWebPermissionRequest != null) {
            pendingWebPermissionRequest.deny();
        }
        pendingWebPermissionRequest = request;
        ActivityCompat.requestPermissions(
                this,
                neededAndroidPerms.toArray(new String[0]),
                REQ_MEDIA_PERMISSIONS
        );
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode,
            @NonNull String[] permissions,
            @NonNull int[] grantResults
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_MEDIA_PERMISSIONS && pendingWebPermissionRequest != null) {
            PermissionRequest req = pendingWebPermissionRequest;
            pendingWebPermissionRequest = null;
            boolean allGranted = grantResults.length > 0;
            for (int r : grantResults) {
                if (r != PackageManager.PERMISSION_GRANTED) {
                    allGranted = false;
                    break;
                }
            }
            if (allGranted) {
                req.grant(req.getResources());
            } else {
                req.deny();
            }
        }
    }
}
