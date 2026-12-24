package org.muixon.workspace;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

final class LocalProjectStore {
    private static final int MAX_FILE = 1024 * 1024;
    private static final int MAX_ARCHIVE = 24 * 1024 * 1024;
    private static final int MAX_FILES = 500;
    private final File projects;
    private final File builds;

    LocalProjectStore(File data) throws IOException {
        projects = new File(data, "projects").getCanonicalFile();
        builds = new File(data, "project-builds").getCanonicalFile();
        Files.createDirectories(projects.toPath()); Files.createDirectories(builds.toPath());
    }

    static String projectName(String name) throws IOException {
        String value = name == null ? "" : name.trim();
        if (!value.matches("[\\p{L}\\p{N}_][\\p{L}\\p{N}_. -]{0,79}") || value.endsWith(".")) throw new IOException("Choose a project name with letters, numbers, spaces, dashes or underscores.");
        return value;
    }

    private static File child(File base, String relative) throws IOException {
        if (relative == null || relative.length() > 600 || relative.indexOf('\\') >= 0) throw new IOException("Enter a valid project-relative path.");
        for (String part : relative.split("/",-1)) {
            if (part.isEmpty() || part.equals(".") || part.equals("..") || part.matches(".*[\\x00-\\x1f<>:\"|?*].*")) throw new IOException("Enter a valid project-relative path.");
        }
        File target = new File(base, relative).getCanonicalFile();
        if (!target.getPath().startsWith(base.getCanonicalPath()+File.separator)) throw new IOException("Path is outside the project.");
        return target;
    }

    File project(String name) throws IOException {
        File folder = child(projects, projectName(name));
        if (!folder.isDirectory()) throw new IOException("Project is missing.");
        return folder;
    }

    JSONArray listProjects() throws IOException {
        JSONArray result = new JSONArray();
        for (File file : entries(projects)) if (file.isDirectory() && !file.getName().startsWith(".")) result.put(file.getName());
        return result;
    }

    String create(String name, String template) throws IOException {
        String title = projectName(name);
        if (!Arrays.asList("ts", "js", "empty").contains(template)) throw new IOException("Choose a project template.");
        File target = child(projects, title);
        if (target.exists()) throw new IOException("A project with that name already exists.");
        File stage = Files.createTempDirectory(projects.toPath(), ".new-").toFile();
        try {
            if (!"empty".equals(template)) {
                String extension = "ts".equals(template) ? "ts" : "js";
                writeInside(stage, "src/main."+extension, "import { greet } from './greet';\n\nconst message = greet('Muixon');\ndocument.getElementById('output').textContent = message;\nconsole.log(message);\n", true);
                String parameter = "ts".equals(template) ? "name: string" : "name";
                writeInside(stage, "src/greet."+extension, "export function greet("+parameter+") {\n  return `Hello, ${name}!`;\n}\n", true);
                writeInside(stage, "index.html", "<!doctype html>\n<html lang=\"en\">\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>Local project</title>\n<h1 id=\"output\">Local project</h1>\n<script src=\"./app.js\" defer></script>\n</html>\n", true);
            }
            Files.move(stage.toPath(), target.toPath());
            return title;
        } finally { removeTree(stage); }
    }

    JSONArray listFiles(String name) throws IOException {
        JSONArray result = new JSONArray();
        for (String relative : files(project(name))) result.put(relative);
        return result;
    }

    String read(String name, String relative) throws IOException {
        return readText(child(project(name),relative));
    }

    void save(String name, String relative, String text, boolean create) throws IOException {
        writeInside(project(name), relative, text, create);
    }

    JSONObject buildInputs(String name) throws Exception {
        File project = project(name);
        JSONObject result = new JSONObject();
        int bytes=0;
        for (String relative : files(project)) {
            if (!relative.matches("(?i).+\\.(js|jsx|mjs|ts|tsx|json|css|html)$") || relative.startsWith("dist/") || relative.startsWith("muixon-build/")) continue;
            File file = child(project,relative);
            bytes += file.length();
            if (bytes>4*MAX_FILE) throw new IOException("JavaScript, TypeScript, HTML and CSS source is limited to 4 MB per build.");
            result.put(relative,readText(file));
        }
        return result;
    }

    void saveBuild(String name, JSONObject output) throws Exception {
        project(name);
        File base = child(builds, projectName(name));
        Files.createDirectories(base.toPath());
        File previous = currentBuild(name);
        File generation = child(base,UUID.randomUUID().toString());
        Files.createDirectory(generation.toPath());
        try {
            writeInside(generation,"app.js",output.getString("app.js"),true);
            writeInside(generation,"index.html",output.getString("index.html"),true);
            if (output.has("app.css")) writeInside(generation,"app.css",output.getString("app.css"),true);
            writeInside(base,"current",generation.getName(),false);
        } catch(Exception error) { removeTree(generation); throw error; }
        if(previous!=null)removeTree(previous);
    }

    File currentBuild(String name) throws IOException {
        File base = child(builds,projectName(name));
        File pointer = child(base,"current");
        if(!pointer.isFile())return null;
        String id=readText(pointer);
        if(!id.matches("[a-f0-9-]{36}"))return null;
        File result=child(base,id);
        return result.isDirectory()?result:null;
    }

    File previewFile(String name, File build, String relative) throws IOException {
        if (!relative.matches("(?i).+\\.(html|js|mjs|css|json|png|jpe?g|gif|webp|svg|ico|woff2?)$")) throw new IOException("File type is not available in preview.");
        for(String part:relative.split("/"))if(part.startsWith("."))throw new IOException("Hidden files are unavailable in preview.");
        File file = child(build,relative);
        if(!file.isFile())file=child(project(name),relative);
        if(!file.isFile()||file.length()>MAX_ARCHIVE)throw new IOException("Preview file is unavailable.");
        return file;
    }

    String importZip(InputStream input, String requestedName) throws IOException {
        String base=projectName(requestedName);
        File stage=Files.createTempDirectory(projects.toPath(),".import-").toFile();
        int files=0, expanded=0, zipEntries=0;
        try(ZipInputStream zip=new ZipInputStream(input)){
            ZipEntry entry;byte[] buffer=new byte[8192];
            while((entry=zip.getNextEntry())!=null){
                if(++zipEntries>MAX_FILES*2)throw new IOException("The archive has too many entries.");
                String name=entry.getName();
                boolean ignored=entry.isDirectory()||name.startsWith("__MACOSX/")||Arrays.asList(name.split("/")).contains(".git")||Arrays.asList(name.split("/")).contains("node_modules")||name.endsWith("/.DS_Store")||name.equals(".DS_Store");
                File file=ignored?null:child(stage,name);
                if(!ignored){if(++files>MAX_FILES)throw new IOException("Import up to 500 project files.");Files.createDirectories(file.getParentFile().toPath());}
                try(OutputStream output=ignored?null:Files.newOutputStream(file.toPath(),StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE)){
                    int count;
                    while((count=zip.read(buffer))!=-1){expanded+=count;if(expanded>MAX_ARCHIVE)throw new IOException("The extracted project exceeds 24 MB.");if(output!=null)output.write(buffer,0,count);}
                }
            }
            if(files==0)throw new IOException("No project files found in the ZIP.");
            String name=base;
            for(int suffix=2;child(projects,name).exists();suffix++)name=base.substring(0,Math.min(base.length(),71))+" "+suffix;
            File[] top=entries(stage);
            File source=top.length==1&&top[0].isDirectory()&&!Arrays.asList("src","public","assets","app").contains(top[0].getName())?top[0]:stage;
            Files.move(source.toPath(),child(projects,name).toPath());
            return name;
        } finally { removeTree(stage); }
    }

    void exportZip(String name, OutputStream destination) throws IOException {
        File project=project(name), build=currentBuild(name);
        List<String> sourceFiles=files(project);
        String outputPrefix="muixon-build/";
        for(int index=2;new File(project,outputPrefix).exists();index++)outputPrefix="muixon-build-"+index+"/";
        try(ZipOutputStream zip=new ZipOutputStream(destination)){
            for(String file:sourceFiles)put(zip,child(project,file),file);
            if(build!=null)for(String file:files(build))put(zip,child(build,file),outputPrefix+file);
        }
    }

    private static void put(ZipOutputStream zip,File file,String name) throws IOException {
        zip.putNextEntry(new ZipEntry(name));Files.copy(file.toPath(),zip);zip.closeEntry();
    }

    private static File[] entries(File folder) throws IOException {
        File[] files=folder.listFiles();if(files==null)throw new IOException("Could not list project files.");
        Arrays.sort(files,(a,b)->a.getName().compareToIgnoreCase(b.getName()));return files;
    }

    private static List<String> files(File root) throws IOException {
        List<String> result=new ArrayList<>();collect(root,root,"",result,0);Collections.sort(result);return result;
    }

    private static void collect(File root,File folder,String prefix,List<String> result,int depth) throws IOException {
        if(depth>24)throw new IOException("Project folders are nested too deeply.");
        for(File file:entries(folder)){
            if(file.getName().startsWith(".")||"node_modules".equals(file.getName()))continue;
            String relative=prefix+file.getName();
            if(!file.getCanonicalFile().equals(child(root,relative)))continue;
            if(file.isDirectory())collect(root,file,relative+"/",result,depth+1);
            else if(file.isFile()){result.add(relative);if(result.size()>MAX_FILES)throw new IOException("Projects support up to 500 files.");}
        }
    }

    private static String readText(File file) throws IOException {
        if(!file.isFile()||file.length()>MAX_FILE)throw new IOException("Open a UTF-8 text file up to 1 MB.");
        byte[] data=Files.readAllBytes(file.toPath());
        try {
            String text=StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(data)).toString();
            if(text.indexOf('\0')>=0)throw new IOException("This file is binary.");
            return text;
        } catch(CharacterCodingException error){throw new IOException("This file is not UTF-8 text.");}
    }

    private static void writeInside(File folder,String relative,String text,boolean create) throws IOException {
        File file=child(folder,relative);byte[] data=text.getBytes(StandardCharsets.UTF_8);
        if(text.indexOf('\0')>=0||data.length>MAX_FILE)throw new IOException("Save UTF-8 text up to 1 MB per file.");
        Files.createDirectories(file.getParentFile().toPath());
        if(create){Files.write(file.toPath(),data,StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE);return;}
        File temporary=File.createTempFile(".muixon-",".tmp",file.getParentFile());
        try { Files.write(temporary.toPath(),data);Files.move(temporary.toPath(),file.toPath(),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING); }
        finally { Files.deleteIfExists(temporary.toPath()); }
    }

    private static void removeTree(File root) {
        if(!root.exists())return;
        File[] children=Files.isSymbolicLink(root.toPath())?null:root.listFiles();if(children!=null)for(File child:children)removeTree(child);
        root.delete();
    }
}
