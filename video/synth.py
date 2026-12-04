import json, os, subprocess, sys, wave
voice = sys.argv[1] if len(sys.argv)>1 else "en_US-ryan-high"
scale = sys.argv[2] if len(sys.argv)>2 else "1.03"
out   = sys.argv[3] if len(sys.argv)>3 else "vo"
lines = json.load(open("lines.json"))
os.makedirs(f"{out}/parts", exist_ok=True)
cues, t = [], 0.0
for i,(scene,text,gap) in enumerate(lines):
    f = f"{out}/parts/{i:03d}.wav"
    subprocess.run(["./tts/bin/python","-m","piper","-m",f"voices/{voice}.onnx",
                    "--length-scale",scale,"--noise-scale","0.60","--noise-w-scale","0.85",
                    "-f",f], input=text.encode(), check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    with wave.open(f) as w: d = w.getnframes()/w.getframerate()
    cues.append({"i":i,"scene":scene,"text":text,"start":round(t,3),"end":round(t+d,3),"gap":gap})
    t += d + gap
json.dump({"voice":voice,"total":round(t,3),"cues":cues}, open(f"{out}/cues.json","w"), indent=1)
# concat with silences
with open(f"{out}/list.txt","w") as fh:
    for i,(s,x,gap) in enumerate(lines):
        fh.write(f"file 'parts/{i:03d}.wav'\n")
        if gap>0:
            sil=f"{out}/parts/sil{i:03d}.wav"
            subprocess.run(["ffmpeg","-y","-f","lavfi","-i",f"anullsrc=r=22050:cl=mono","-t",str(gap),sil],
                           stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
            fh.write(f"file 'parts/sil{i:03d}.wav'\n")
subprocess.run(["ffmpeg","-y","-f","concat","-safe","0","-i",f"{out}/list.txt","-ar","48000","-ac","1",f"{out}/raw.wav"],
               stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
print(f"{voice}  total {t:.1f}s  ({t/60:.2f} min)")
