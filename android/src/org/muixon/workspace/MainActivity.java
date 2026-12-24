package org.muixon.workspace;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.DialogInterface;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

public final class MainActivity extends Activity {
    private static final int PICK_FILE = 21;
    private WebView web;
    private View welcome;
    private String origin = "";
    private ValueCallback<Uri[]> fileSelection;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setBackgroundColor(Color.rgb(16, 24, 32));
        LinearLayout header = new LinearLayout(this);
        header.setPadding(16, 8, 16, 8);
        header.setGravity(android.view.Gravity.CENTER_VERTICAL);
        TextView title = new TextView(this);
        title.setText("Muixon"); title.setTextColor(Color.rgb(128, 213, 191)); title.setTextSize(20);
        header.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        Button projects = new Button(this); projects.setText("Local projects");
        projects.setOnClickListener(v -> openLocalProjects()); header.addView(projects);
        Button server = new Button(this); server.setText("Change host");
        server.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { chooseHost(); } }); header.addView(server);
        layout.addView(header, new LinearLayout.LayoutParams(-1, -2));
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(16, 24, 32));
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(true);
        web.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (sameHost(uri)) return false;
                if ("https".equals(uri.getScheme()) || "http".equals(uri.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (ActivityNotFoundException ignored) {}
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileSelection != null) fileSelection.onReceiveValue(null);
                fileSelection = callback;
                try { startActivityForResult(params.createIntent(), PICK_FILE); }
                catch (ActivityNotFoundException error) { fileSelection.onReceiveValue(null); fileSelection = null; }
                return true;
            }
        });
        web.setDownloadListener(new DownloadListener() { @Override public void onDownloadStart(String url, String userAgent, String disposition, String mime, long size) {
            Uri uri = Uri.parse(url);
            if (!sameHost(uri)) return;
            String filename = uri.getLastPathSegment();
            if (filename == null || !filename.matches("[A-Za-z0-9._-]+")) filename = "muixon-download";
            try {
                DownloadManager.Request request = new DownloadManager.Request(uri);
                String cookie = CookieManager.getInstance().getCookie(url);
                if (cookie != null) request.addRequestHeader("Cookie", cookie);
                request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename);
                ((DownloadManager)getSystemService(DOWNLOAD_SERVICE)).enqueue(request);
            } catch (Exception error) { Toast.makeText(MainActivity.this, "Download failed", Toast.LENGTH_SHORT).show(); }
        }});
        layout.addView(web, new LinearLayout.LayoutParams(-1, 0, 1));
        LinearLayout offline = new LinearLayout(this);offline.setOrientation(LinearLayout.VERTICAL);offline.setGravity(android.view.Gravity.CENTER);offline.setPadding(24,20,24,20);
        TextView localLabel=new TextView(this);localLabel.setText("Work on this device or connect to a Muixon host.");localLabel.setTextColor(Color.rgb(229,237,240));localLabel.setGravity(android.view.Gravity.CENTER);offline.addView(localLabel);
        Button start=new Button(this);start.setText("Open local projects");start.setOnClickListener(v->openLocalProjects());offline.addView(start);
        welcome=offline;layout.addView(offline,new LinearLayout.LayoutParams(-1,0,1));
        layout.setOnApplyWindowInsetsListener((view,insets)->{view.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());return insets;});
        setContentView(layout);
        String saved = getPreferences(MODE_PRIVATE).getString("host", "");
        if (saved.isEmpty() || !connect(saved)) { web.setVisibility(View.GONE); welcome.setVisibility(View.VISIBLE); }
    }

    private void openLocalProjects(){startActivity(new Intent(this,LocalProjectsActivity.class));}

    private boolean sameHost(Uri uri) {
        return origin.equals(uri.getScheme() + "://" + uri.getAuthority());
    }

    private void chooseHost() {
        EditText field = new EditText(this);
        field.setSingleLine(true); field.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        field.setHint("https://your-muixon-host.example"); field.setText(origin);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("Connect to Muixon")
            .setMessage("Enter your Muixon host's HTTPS address. For private Wi-Fi pairing, use Download apps > Android pairing on your computer, transfer the Muixon certificate, and install it as a CA certificate in Android settings. Then sign in with your Muixon owner account.")
            .setView(field).setPositiveButton("Connect", null).setNegativeButton("Cancel", null).create();
        dialog.setOnShowListener(new DialogInterface.OnShowListener() { @Override public void onShow(DialogInterface shown) {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(new View.OnClickListener() { @Override public void onClick(View button) {
                if (connect(field.getText().toString().trim())) dialog.dismiss(); else field.setError("Enter a valid HTTPS host address");
            }});
        }}); dialog.show();
    }

    private boolean connect(String address) {
        Uri uri = Uri.parse(address);
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null) return false;
        origin = "https://" + uri.getAuthority();
        getPreferences(MODE_PRIVATE).edit().putString("host", origin).apply();
        welcome.setVisibility(View.GONE);web.setVisibility(View.VISIBLE);
        web.loadUrl(origin + "/app"); return true;
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PICK_FILE && fileSelection != null) {
            fileSelection.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data)); fileSelection = null;
        }
    }

    @Override public void onBackPressed() { if (web.canGoBack()) web.goBack(); else super.onBackPressed(); }
    @Override protected void onDestroy() { if (fileSelection != null) fileSelection.onReceiveValue(null); web.destroy(); super.onDestroy(); }
}
