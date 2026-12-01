#!/bin/sh
# Synthetic camera publisher, launched on demand by mediamtx.
# usage: fakecam.sh <vendor> <channel> <main|sub> <rtsp publish url>
set -eu
# $1 (vendor) only selects the URL style in dvr-sim; the picture is the same for both.
ch="$2"; quality="$3"; url="$4"

if [ "$quality" = "main" ]; then size=1280x720; fps=10; br=1500k; else size=640x360; fps=5; br=384k; fi
codec="libx264 -preset ultrafast -tune zerolatency -profile:v baseline"
src="testsrc2=size=${size}:rate=${fps}"
duration=""

case "$ch" in
  5) src="testsrc2=size=${size}:rate=1,trim=end_frame=1,loop=loop=-1:size=1:start=0,setpts=N/(${fps}*TB)" ;;
  6) src="color=c=black:size=${size}:rate=${fps}" ;;
  7) if [ "$quality" = "main" ]; then codec="libx265 -preset ultrafast -x265-params log-level=error"; fi ;;
  8) duration="-t 45" ;;
  9) if [ -f /media/sample.mp4 ]; then
       exec ffmpeg -hide_banner -loglevel error -re -stream_loop -1 -i /media/sample.mp4 \
         -vf "scale=${size%x*}:-2,fps=${fps}" -an -c:v libx264 -preset ultrafast -tune zerolatency \
         -b:v "$br" -g "$((fps*2))" -f rtsp -rtsp_transport tcp "$url"
     fi ;;
esac

# shellcheck disable=SC2086 # codec/duration are intentionally word-split option lists
exec ffmpeg -hide_banner -loglevel error -re -f lavfi -i "$src" $duration \
  -an -c:v $codec -b:v "$br" -g "$((fps*2))" -pix_fmt yuv420p \
  -f rtsp -rtsp_transport tcp "$url"
