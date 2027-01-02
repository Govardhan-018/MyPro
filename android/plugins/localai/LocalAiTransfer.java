package MYPRO_PACKAGE.localai;

import java.io.*;
import java.security.*;
import java.util.Locale;

/** Disk/HTTP response invariants, intentionally independent from Android and
 * LiteRT so the same production transfer path can be regression-tested on a JVM. */
final class LocalAiTransfer {
  interface Check { void run() throws IOException; }
  interface Progress { void update(long count) throws Exception; }

  static long responseOffset(int code, String contentRange, long offset, long total) throws IOException {
    if(offset>0&&code==206){
      String expected="bytes "+offset+"-"+(total-1)+"/"+total;
      if(expected.equals(contentRange))return offset;
      throw new IOException("Invalid resume range. Saved bytes retained.");
    }
    if(code==200)return 0; // server ignored Range; truncate rather than append
    throw new IOException("Model download unavailable (HTTP "+code+").");
  }

  static void copy(InputStream input,File part,long offset,long total,Check check,Progress progress)throws Exception{
    if(offset<0||offset>total||(offset>0&&part.length()!=offset))throw new IOException("Saved model size changed. Retry.");
    long count=offset;
    try(FileOutputStream out=new FileOutputStream(part,offset>0)){
      byte[] buffer=new byte[256*1024];int n;
      try{
        while((n=input.read(buffer))!=-1){
          check.run();
          if(count+n>total)throw new IOException("Model size mismatch.");
          out.write(buffer,0,n);count+=n;progress.update(count);
        }
      }finally{out.getFD().sync();}
    }
  }

  static void verify(File source,long total,String expectedHash,Check check)throws Exception{
    if(!source.isFile()||source.length()!=total)throw new IOException("Download incomplete. Resume to finish.");
    MessageDigest sha=MessageDigest.getInstance("SHA-256");
    try(InputStream in=new FileInputStream(source)){
      byte[] buffer=new byte[256*1024];int n;
      while((n=in.read(buffer))!=-1){check.run();sha.update(buffer,0,n);}
    }
    StringBuilder hash=new StringBuilder();for(byte b:sha.digest())hash.append(String.format(Locale.ROOT,"%02x",b&255));
    if(!expectedHash.equals(hash.toString()))throw new IOException("Checksum failed. Remove the model file or partial download before retrying.");
    check.run();
  }

  static void publish(File part,File destination)throws IOException{
    if(destination.exists()||!part.getParentFile().equals(destination.getParentFile())||!part.renameTo(destination))
      throw new IOException("Could not install the model.");
  }
}
