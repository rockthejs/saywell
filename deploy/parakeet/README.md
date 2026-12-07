# Parakeet speech-to-text (local)

NVIDIA Parakeet TDT 0.6B v3 running on your Mac's GPU through MLX, with a small
OpenAI-compatible server so Open WebUI (and Saywell's client edition) can use it.
Nothing leaves your Mac. Uploaded audio is deleted as soon as it's transcribed.

## Install

    bash ~/AI-Lab/parakeet/install.sh

Takes a few minutes the first time (Python, the library and a 1 to 2 GB model).
It starts the server and sets it to start again at every login.

## Open WebUI

Admin Panel > Settings > Audio > Speech-to-Text:

| Setting      | Value |
|--------------|-------|
| Engine       | OpenAI |
| API Base URL | `http://host.docker.internal:8178/v1` if Open WebUI runs in Docker, otherwise `http://localhost:8178/v1` |
| API Key      | `local` (not checked) |
| STT Model    | `parakeet-tdt-0.6b-v3` |

Then attach an mp3 (or m4a, wav) in a chat: Open WebUI transcribes it and adds the
text to the conversation. The microphone button uses it too.

If Open WebUI in Docker can't reach it, run the installer again with
`PARAKEET_HOST=0.0.0.0 bash install.sh` (this lets other machines on your network
reach it too, so only do it on a trusted network).

## Terminal

    transcribe "meeting.mp3"                      # -> meeting.txt beside it
    transcribe --srt "talk.mp4"                   # video works; also writes talk.srt
    transcribe "/Volumes/Crucial X6/Some folder"  # every audio/video file in the folder

Files that already have a .txt are skipped, so you can stop and resume.

## Direct API

    curl -F file=@meeting.mp3 http://127.0.0.1:8178/v1/audio/transcriptions
    curl -F file=@meeting.mp3 -F response_format=srt http://127.0.0.1:8178/v1/audio/transcriptions

Formats: json (default), text, srt, vtt, verbose_json.

## Notes

- English and 24 other European languages, with punctuation and capitals.
- Long files are handled in 2-minute chunks with overlap.
- Log: `logs/server.log`. Remove everything: `bash uninstall.sh`.
- Settings via environment variables: PARAKEET_PORT (8178), PARAKEET_HOST (127.0.0.1),
  PARAKEET_MODEL, PARAKEET_CHUNK_SECONDS, PARAKEET_MAX_MB.
