package com.latescent.folio;

import android.graphics.Color;
import android.os.Build;
import android.view.View;
import android.view.Window;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 原生系统栏同步插件：
 * 1. 随应用浅色 / 深色主题切换实时更新状态栏与导航栏图标明暗以及 WebView 底色；
 *    API 26+ 保持透明系统栏铺底，让底部导航栏/三按键区无缝衔接。
 * 2. 提供 getInsets 供前端冷启动首帧主动拉取 WindowInsets 安全区与导航模式。
 */
@CapacitorPlugin(name = "SystemBars")
public class SystemBarsPlugin extends Plugin {
    @PluginMethod
    public void setStyle(PluginCall call) {
        final boolean isDark = Boolean.TRUE.equals(call.getBoolean("dark", false));
        final String fallbackHex = isDark ? "#131314" : "#FFFFFF";
        final String colorHex = call.getString("color", fallbackHex);

        int parsedColor;
        try {
            parsedColor = Color.parseColor(colorHex != null ? colorHex : fallbackHex);
        } catch (IllegalArgumentException e) {
            parsedColor = Color.parseColor(fallbackHex);
        }
        final int finalColor = parsedColor;

        if (getActivity() == null) {
            call.resolve();
            return;
        }

        getActivity().runOnUiThread(() -> {
            try {
                Window window = getActivity().getWindow();
                if (window != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        window.setNavigationBarContrastEnforced(false);
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        window.setStatusBarColor(Color.TRANSPARENT);
                        window.setNavigationBarColor(Color.TRANSPARENT);
                    } else {
                        window.setStatusBarColor(finalColor);
                        window.setNavigationBarColor(finalColor);
                    }
                    View decor = window.getDecorView();
                    WindowInsetsControllerCompat controller =
                            new WindowInsetsControllerCompat(window, decor);
                    controller.setAppearanceLightStatusBars(!isDark);
                    controller.setAppearanceLightNavigationBars(!isDark);
                }
                if (this.bridge != null && this.bridge.getWebView() != null) {
                    this.bridge.getWebView().setBackgroundColor(finalColor);
                }
            } catch (Exception ignored) {
                // 忽略旧机型系统栏 API 差异
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void getInsets(PluginCall call) {
        if (getActivity() instanceof MainActivity) {
            final MainActivity act = (MainActivity) getActivity();
            act.runOnUiThread(() -> {
                try {
                    Window window = act.getWindow();
                    if (window != null) {
                        WindowInsetsCompat rootInsets =
                                ViewCompat.getRootWindowInsets(window.getDecorView());
                        if (rootInsets != null) {
                            act.updateInsetsFromWindow(rootInsets);
                        }
                    }
                } catch (Exception ignored) {
                    // 回退缓存值
                }
                JSObject res = new JSObject();
                res.put("top", act.lastTopDp);
                res.put("bottom", act.lastBottomDp);
                res.put("left", act.lastLeftDp);
                res.put("right", act.lastRightDp);
                res.put("imeBottom", act.lastImeBottomDp);
                res.put("navMode", act.lastNavMode);
                call.resolve(res);
            });
            return;
        }
        JSObject empty = new JSObject();
        empty.put("top", 0);
        empty.put("bottom", 0);
        empty.put("left", 0);
        empty.put("right", 0);
        empty.put("imeBottom", 0);
        empty.put("navMode", "gesture");
        call.resolve(empty);
    }
}
