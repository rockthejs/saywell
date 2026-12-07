#!/usr/bin/env python3
"""Transcribe audio or video files with Parakeet and save the text next to each one.

  transcribe "meeting.mp3"                 -> meeting.txt
  transcribe --srt *.mp4                   -> also writes subtitles (.srt)
  transcribe "/Volumes/Drive/Some folder"  -> every audio/video file in the folder
"""
import argparse, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import server  # reuse the same model loading and formatting

MEDIA = {".mp3", ".m4a", ".wav", ".aac", ".flac", ".ogg", ".opus", ".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi"}


def files_from(args):
    for a in args:
        if os.path.isdir(a):
            for name in sorted(os.listdir(a)):
                if os.path.splitext(name)[1].lower() in MEDIA and not name.startswith("."):
                    yield os.path.join(a, name)
        else:
            yield a


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("paths", nargs="+")
    ap.add_argument("--srt", action="store_true", help="also save subtitles with timings")
    ap.add_argument("--force", action="store_true", help="redo files that already have a .txt")
    a = ap.parse_args()
    todo = list(files_from(a.paths))
    if not todo:
        sys.exit("No audio or video files found.")
    for i, path in enumerate(todo, 1):
        base = os.path.splitext(path)[0]
        if os.path.exists(base + ".txt") and not a.force:
            print(f"[{i}/{len(todo)}] skip (already done): {os.path.basename(path)}")
            continue
        print(f"[{i}/{len(todo)}] {os.path.basename(path)} ...", flush=True)
        t = time.time()
        try:
            text, segments = server.transcribe_file(path)
        except Exception as e:
            print(f"   failed: {e}")
            continue
        with open(base + ".txt", "w", encoding="utf-8") as f:
            f.write(text + "\n")
        if a.srt:
            with open(base + ".srt", "w", encoding="utf-8") as f:
                f.write(server.as_srt(segments))
        print(f"   done in {time.time() - t:.0f}s -> {os.path.basename(base)}.txt")


if __name__ == "__main__":
    main()
