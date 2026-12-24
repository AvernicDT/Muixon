package org.muixon.workspace;

import android.app.Activity;
import android.app.Dialog;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

public final class LocalProjectsActivity extends Activity {
    private static final String EDITOR_HOST="workspace.muixon.invalid";
    private static final String PREVIEW_HOST="preview.muixon.invalid";
    private static final String EDITOR_CSP="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; worker-src blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
    private static final String PREVIEW_CSP="default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";
    private static final int IMPORT=31, EXPORT=32;
    private LocalProjectStore store;
    private WebView editor;
    private Dialog previewDialog;
    private String exportProject;
    private boolean fileOperation;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        try { store=new LocalProjectStore(getFilesDir()); }
        catch(IOException error){TextView message=new TextView(this);message.setText("Could not open local storage.");setContentView(message);return;}
        if(state!=null)exportProject=state.getString("exportProject");
        editor=new WebView(this);configure(editor);
        editor.getSettings().setDomStorageEnabled(true);
        editor.setWebChromeClient(new WebChromeClient());
        editor.addJavascriptInterface(new ProjectBridge(),"MuixonProjects");
        editor.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){return true;}
            @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request){
                Uri uri=request.getUrl();if(!sameOrigin(uri,EDITOR_HOST)||!"GET".equals(request.getMethod()))return missing();
                String item=uri.getPath();
                if(item==null||!item.matches("/(?:index\\.html|workspace\\.js|compiler\\.js|workspace\\.css|esbuild\\.js|esbuild\\.wasm)"))return missing();
                try{return response(mime(item),getAssets().open("workspace"+item),EDITOR_CSP);}
                catch(IOException error){return missing();}
            }
        });
        FrameLayout container=new FrameLayout(this);container.setBackgroundColor(Color.rgb(16,24,32));
        container.addView(editor,new FrameLayout.LayoutParams(-1,-1));
        container.setOnApplyWindowInsetsListener((view,insets)->{
            view.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets;
        });
        setContentView(container);editor.loadUrl("https://"+EDITOR_HOST+"/index.html");
    }

    private static void configure(WebView web){
        web.setBackgroundColor(Color.rgb(16,24,32));
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    }

    private final class ProjectBridge {
        @JavascriptInterface public String call(String action,String data) {
            try {
                JSONObject request=new JSONObject(data);
                Object result=JSONObject.NULL;
                switch(action){
                    case "projects": result=store.listProjects();break;
                    case "create": result=store.create(request.getString("name"),request.getString("template"));break;
                    case "files": result=store.listFiles(request.getString("project"));break;
                    case "read": result=store.read(request.getString("project"),request.getString("path"));break;
                    case "save":store.save(request.getString("project"),request.getString("path"),request.getString("text"),request.getBoolean("create"));break;
                    case "inputs":result=store.buildInputs(request.getString("project"));break;
                    case "build":store.saveBuild(request.getString("project"),request.getJSONObject("output"));break;
                    case "preview":{
                        String name=request.getString("project");File build=store.currentBuild(name);
                        if(build==null)throw new IOException("Build the project first.");
                        runOnUiThread(()->showPreview(name,build));break;
                    }
                    case "import":runOnUiThread(()->pickArchive(false,null));break;
                    case "export":{
                        String name=request.getString("project");store.project(name);runOnUiThread(()->pickArchive(true,name));break;
                    }
                    case "back":runOnUiThread(()->finish());break;
                    default:throw new IOException("Unknown project operation.");
                }
                return new JSONObject().put("value",result).toString();
            }catch(Exception error){
                try{return new JSONObject().put("error",error.getMessage()==null?"Project operation failed.":error.getMessage()).toString();}
                catch(Exception ignored){return "{\"error\":\"Project operation failed.\"}";}
            }
        }
    }

    private void showPreview(String project,File build){
        if(isFinishing()||isDestroyed()||previewDialog!=null)return;
        Dialog dialog=new Dialog(this);previewDialog=dialog;
        LinearLayout layout=new LinearLayout(this);layout.setOrientation(LinearLayout.VERTICAL);layout.setBackgroundColor(Color.rgb(16,24,32));
        LinearLayout header=new LinearLayout(this);header.setPadding(12,4,8,4);header.setGravity(android.view.Gravity.CENTER_VERTICAL);
        TextView title=new TextView(this);title.setText("Local preview");title.setTextColor(Color.WHITE);title.setTextSize(17);
        header.addView(title,new LinearLayout.LayoutParams(0,-2,1));
        Button close=new Button(this);close.setText("Close");close.setOnClickListener(view->dialog.dismiss());header.addView(close);
        layout.addView(header,new LinearLayout.LayoutParams(-1,-2));
        WebView preview=new WebView(this);configure(preview);
        preview.setBackgroundColor(Color.WHITE);
        preview.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){return !request.isForMainFrame()||!sameOrigin(request.getUrl(),PREVIEW_HOST);}
            @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request){
                Uri uri=request.getUrl();if(!sameOrigin(uri,PREVIEW_HOST)||!"GET".equals(request.getMethod()))return missing();
                String relative=uri.getPath();if(relative==null||relative.length()<2)return missing();
                try{File file=store.previewFile(project,build,relative.substring(1));return response(mime(relative),new FileInputStream(file),PREVIEW_CSP);}
                catch(IOException error){return missing();}
            }
        });
        layout.addView(preview,new LinearLayout.LayoutParams(-1,0,1));
        ScrollView logs=new ScrollView(this);TextView console=new TextView(this);console.setTextColor(Color.rgb(171,202,198));console.setTextSize(12);console.setTypeface(android.graphics.Typeface.MONOSPACE);console.setPadding(12,8,12,8);console.setText("Console\n");logs.addView(console);
        layout.addView(logs,new LinearLayout.LayoutParams(-1,(int)(112*getResources().getDisplayMetrics().density)));
        preview.setWebChromeClient(new WebChromeClient(){
            @Override public boolean onConsoleMessage(ConsoleMessage message){
                String line=message.message();String next=console.getText()+line.substring(0,Math.min(line.length(),1000))+"\n";
                console.setText(next.substring(Math.max(0,next.length()-12000)));logs.post(()->logs.fullScroll(ScrollView.FOCUS_DOWN));return true;
            }
        });
        dialog.setContentView(layout);dialog.setOnDismissListener(ignored->{preview.stopLoading();((ViewGroup)preview.getParent()).removeView(preview);preview.destroy();previewDialog=null;});
        dialog.show();if(dialog.getWindow()!=null)dialog.getWindow().setLayout(-1,-1);
        preview.loadUrl("https://"+PREVIEW_HOST+"/index.html");
    }

    private void pickArchive(boolean save,String project){
        if(fileOperation)return;
        exportProject=project;
        Intent intent=new Intent(save?Intent.ACTION_CREATE_DOCUMENT:Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(save?"application/zip":"*/*");
        if(save)intent.putExtra(Intent.EXTRA_TITLE,project+".zip");
        try{startActivityForResult(intent,save?EXPORT:IMPORT);}catch(Exception error){notifyEditor("", "File picker unavailable.");}
    }

    @Override protected void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);
        if((request!=IMPORT&&request!=EXPORT)||result!=RESULT_OK||data==null||data.getData()==null){if(request==IMPORT||request==EXPORT)notifyEditor("","File selection cancelled.");return;}
        Uri uri=data.getData();String project=exportProject;fileOperation=true;
        new Thread(()->{
            String imported="",message;
            try{
                if(request==IMPORT){
                    String name=archiveName(uri);
                    try(InputStream stream=getContentResolver().openInputStream(uri)){if(stream==null)throw new IOException("Could not open ZIP.");imported=store.importZip(stream,name);}
                    message="Project imported into local storage.";
                }else{
                    if(project==null)throw new IOException("Select a project to export.");
                    try(OutputStream stream=getContentResolver().openOutputStream(uri,"w")){if(stream==null)throw new IOException("Could not open ZIP destination.");store.exportZip(project,stream);}
                    message="Project ZIP exported.";
                }
            }catch(Exception error){message=error.getMessage()==null?"File operation failed.":error.getMessage();}
            String name=imported, status=message;
            runOnUiThread(()->{fileOperation=false;notifyEditor(name,status);});
        },"muixon-project-archive").start();
    }

    private String archiveName(Uri uri){
        try(Cursor cursor=getContentResolver().query(uri,new String[]{OpenableColumns.DISPLAY_NAME},null,null,null)){
            if(cursor!=null&&cursor.moveToFirst()){
                String name=cursor.getString(0).replaceFirst("(?i)\\.zip$","").replaceAll("[^\\p{L}\\p{N}_. -]","-").replaceAll("^[ .-]+|[ .]+$","");
                if(!name.isEmpty())return name.substring(0,Math.min(72,name.length())).replaceAll("[ .]+$","");
            }
        }catch(Exception ignored){}
        return "Imported project";
    }

    private void notifyEditor(String name,String status){
        if(editor!=null&&!isDestroyed())editor.evaluateJavascript("globalThis.archiveFinished?.("+JSONObject.quote(name)+","+JSONObject.quote(status)+")",null);
    }

    private static boolean sameOrigin(Uri uri,String host){return "https".equals(uri.getScheme())&&host.equals(uri.getHost())&&uri.getPort()==-1&&uri.getUserInfo()==null;}
    private static WebResourceResponse response(String mime,InputStream stream,String csp){
        Map<String,String> headers=new HashMap<>();headers.put("Content-Security-Policy",csp);headers.put("X-Content-Type-Options","nosniff");headers.put("Cache-Control","no-store");
        String encoding=mime.startsWith("text/")||mime.equals("application/javascript")||mime.equals("application/json")?"UTF-8":null;
        return new WebResourceResponse(mime,encoding,200,"OK",headers,stream);
    }
    private static WebResourceResponse missing(){return new WebResourceResponse("text/plain","UTF-8",404,"Not Found",Collections.emptyMap(),new ByteArrayInputStream(new byte[0]));}
    private static String mime(String path){
        String value=path.toLowerCase(Locale.ROOT);
        if(value.endsWith(".html"))return "text/html";
        if(value.endsWith(".js")||value.endsWith(".mjs"))return "application/javascript";
        if(value.endsWith(".css"))return "text/css";
        if(value.endsWith(".wasm"))return "application/wasm";
        if(value.endsWith(".json"))return "application/json";
        if(value.endsWith(".svg"))return "image/svg+xml";
        if(value.endsWith(".png"))return "image/png";
        if(value.endsWith(".jpg")||value.endsWith(".jpeg"))return "image/jpeg";
        if(value.endsWith(".gif"))return "image/gif";
        if(value.endsWith(".webp"))return "image/webp";
        if(value.endsWith(".ico"))return "image/x-icon";
        if(value.endsWith(".woff2"))return "font/woff2";
        if(value.endsWith(".woff"))return "font/woff";
        return "application/octet-stream";
    }
    @Override protected void onSaveInstanceState(Bundle state){super.onSaveInstanceState(state);state.putString("exportProject",exportProject);}
    @Override public void onBackPressed(){if(editor==null)super.onBackPressed();else editor.evaluateJavascript("globalThis.requestWorkspaceExit?.()",null);}
    @Override protected void onDestroy(){if(previewDialog!=null)previewDialog.dismiss();if(editor!=null){editor.removeJavascriptInterface("MuixonProjects");editor.destroy();editor=null;}super.onDestroy();}
}
