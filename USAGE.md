# comfywebm: usage reference

Everything the README leaves out: each feature in detail, the keys, the
built-in presets, what ffmpeg needs, the files the app keeps, privacy, and
building it yourself. For an overview and the downloads, see
[README.md](README.md).

- [Features](#features)
- [Keys](#keys)
- [Built-in presets](#built-in-presets)
- [Requirements](#requirements)
- [Files](#files)
- [Privacy](#privacy)
- [Questions](#questions)
- [Building from source](#building-from-source)
- [Credits](#credits)

## Features

- **Input**: local files (open, or the first command-line argument; drag and
  drop onto the preview area), and web links through yt-dlp: title, uploader,
  duration and thumbnail before downloading, a quality choice (Best available
  unless another is picked), and an optional "only download part" start and
  end. Several videos opened or dropped at once go on one timeline, in file
  name order; dropped on the Queue they become one whole-file job each.
- **Several clips on the timeline**: "Add clips" under the timeline, or videos
  dropped on the timeline, go after the ones there and are joined into one
  file. The row of blocks under the thumbnails is the clips: drag one to
  rearrange them, click it to go to its start, x takes it off the timeline (the
  file is not touched). Each clip gets a range over all of it: drag its ends to
  trim, or remove it to leave the clip out. Ranges, keyframes and scene cuts
  move with their clip. A block dropped on another takes its place, in this row
  and in the Output strip. While every clip has one range, dragging in the
  Output strip moves the clips too; with a clip cut into several ranges it
  orders the ranges only, and moving a clip puts it back in timeline order. The first clip sets the picture size and frame rate; others are fitted
  into it with black bars, and a clip without sound is silent. "Fill frame"
  (beside Play edit, when a clip has another shape) zooms every clip until it fills the
  frame, cutting off what reaches past it evenly on both sides; clips added
  later follow the last choice. The button on a clip's block does it for that
  clip alone. The crop,
  adjustments, rotation, speed ramp, Follow and fades are over the whole
  timeline. Black bars, Auto color and tracking read the clip at the playhead.
  Gyroflow and RIFE work on one file, so the other stabilizer and the built-in
  interpolation are used; Cut only copies one range of one clip. Videos only:
  Splits also joins pictures. The arrangement is not kept when the file is
  closed; a job's Edit button in the queue brings it back.
- **Splits**: a tab for combining two or more videos or pictures (PNG,
  JPEG, WebP, BMP, TIFF) into one output. Add them (button or drop), set each
  video's start and end, and reorder them. How to combine: side by side (the
  default), stacked, a grid (as square as possible; an empty place gets the
  gap color), or one after another. A picture beside a video stays on screen
  for the result's whole length; one after another it shows for a length you
  set (5 seconds to start with). The final shape (Auto: the shape that wastes
  the least space; 16:9, 9:16, 1:1, 4:5); for a split screen the shape of
  each part, which sets the final shape (two 9:16 parts side by side make
  9:8). Size: Auto (as large as the size limit allows) or Small, Medium,
  Large, each shown in pixels for the shape and kept within the preset's
  largest size. Fill each space: the whole picture with bars, fill it and cut
  the edges, or the picture over a blurred copy. Split screen also has: sizes
  of the parts (fit each clip, equal, first clip larger, or by hand), sound
  from one clip (the first clip that has sound to start with), all mixed, or
  none, the length of the shortest or the longest video (the others hold
  their last frame, or with "Longest, loop" start again from their start
  until the longest one ends, their sound too), and a gap with its color. The frame rate is the highest
  of the videos (at most 60), within the sidebar's cap.
  - **Crop and zoom** each clip: Crop on its row (or double-click its part in
    the preview) shows the whole picture with a crop rectangle, the aspect
    buttons of the editor plus Part (the shape of the space the clip fills;
    with Auto shapes the space follows the crop, so Part is free), a custom
    ratio, x/y/w/h, and a zoom slider. Enter or Esc (or Done) leaves crop
    mode. In the preview, drag a part to move its picture and use the wheel
    to zoom at the pointer.
  - **By hand**: drag the line between two parts (side by side or stacked) to
    change their sizes.
  - **Match**: the Match button on a row makes that clip as long as the other
    one (with three or more clips, a list of them); a video keeps its start
    when the file is long enough. The ends of a video's range snap to the
    other clips' lengths while dragged.
  - **Timeline**: each video's row has a track of the whole file with a
    filmstrip: drag an end to trim, drag the range to move it, click in it to
    show that moment. A seek bar under the preview covers the whole result
    (one after another, with a block per clip). Play (or Space) plays the
    result; Loop (on to start with) plays it again from the start at the end.
  - The preview shows the parts where the engine puts them, with their crops,
    and plays them together. Right-click a part or a row for crop, match,
    move and remove. The sidebar's settings (preset, size limit, format,
    codec, caption, watermark, adjustments, speed) apply to the result; the
    sidebar's crop, rotation, flips, subtitles and cut-only do not. The
    preview shows the adjustments on every clip (hold `\` for the clips
    without them); the gap color and the bars stay as they are.
- **Batch**: a tab for encoding many files with the same settings. Add files,
  a folder (optionally with subfolders) or drop them. Each file is planned with
  the current settings and checked: a picture too poor for the size limit,
  longer than the preset allows, scaled down, a different orientation or size
  than the rest, variable frame rate, interlaced or HDR, no audio track. Most
  checks offer a fix to apply with one click (cap at 30 fps, trim, leave out the
  sound, crop in the editor). Each file can have its own trim and crop (set in
  the editor, then "Save to batch"), frame rate cap and sound switch. "Join
  into one file" joins the included files in list order into one output at
  the first file's picture size and frame rate (other sizes get black bars;
  a file without sound gets silence).
- **Download only**: the Open URL dialog can also just save the original file
  and keep it, without a look-up first. It goes to your Downloads folder (or the
  folder set in Settings) in its own container (MP4, WebM, else MKV).
- **Ranges**: one or more ranges on the timeline, set with `I` / `O` at the
  playhead or by dragging handles. Add range (`N`) adds another one at the
  playhead; Ctrl+drag a range itself to move it with
  its length kept. A click or drag on a range (or anywhere on the track) seeks,
  and the picture follows while you drag; a plain drag never moves a range. Several ranges are joined into one file, or
  sent as separate jobs with "Separate files". Play plays the selected range:
  from its start when the playhead is outside it, stopping at its end (with
  Loop, `L`, again from its start). Click past the end while playing to keep
  watching there.
- **Timeline**: thumbnails and the audio waveform behind the ranges (made in
  the background, cached; switch off in Settings). Thumbnails come from every
  frame, one per second, after a first set from key frames only; Settings can
  keep them to key frames, which is faster but can repeat one picture for
  several seconds. Ctrl+wheel zooms (the wheel
  pans while zoomed), a button (or `Z`) zooms to the selected range, or to the
  selected Follow keyframes when two or more are selected, dragging across the
  ruler zooms to that span, and `Shift+Z` shows the whole file. There is a time ruler,
  an overview of the whole file while zoomed, and the time under the pointer.
  Range edges snap to the playhead, the other ranges and the file's ends (hold
  Alt to place freely). "Find cuts" marks where the picture cuts to a new shot;
  edges snap to those too, and `[` / `]` jump between them. It reads the video
  once (the button shows how far) and finds cuts the way PySceneDetect's
  adaptive detector does: a frame whose change stands out from the frames
  around it, so camera moves and light shows are not cuts; a flash or strobe
  (the picture comes back within 0.4 s) is not one either; a fade through
  black is one cut in its middle; shots are at least 0.5 s. Fewer cuts /
  Normal / More cuts in Settings > Look > Find cuts changes the result at once. Undo and redo (Ctrl+Z, Ctrl+Shift+Z) cover ranges,
  their order, the crop, rotation, flips, adjustments, the speed ramp, the
  zoom and the follow path. The History panel (`H`, or the clock button in the
  top bar, with undo and redo in it) lists every step
  with what changed ("Moved range 2 to 12.5 s", "Crop 960x540") and when,
  newest first; click one to go back (or forward) to it. Undone steps stay
  greyed until a new edit replaces them. "Start fresh" at its foot (after a
  warning) removes every edit of the file (ranges, crop, rotation, flips,
  adjustments, speed ramp, zoom, follow path) and the history, and the file
  opens without them next time; the encode settings stay. Reopening a file brings back its
  ranges and crop, with the playhead at the selected range.
- **Edit strip**: with two or more ranges, a strip under the timeline shows the
  joined output in order. Drag a block to change the order, click it to jump to
  it, and "Play edit" plays the ranges one after another in that order. A
  click on a range or a block while it plays goes on from there in output
  order; a click between ranges plays on into the next range.
- **Crop**: drawn on the picture with 8 handles (Crop, or `C`; Done goes back
  to the picture, which then shows only the cropped part), moved by dragging or with the
  arrow keys, numeric x/y/w/h. Aspect lock: free, 1:1, 16:9, 9:16, 4:3, 4:5,
  a "More" list (3:4, 2:3, 3:2, 5:4, 2:1, 1.85:1, 2.39:1, 21:9, 32:9, 9:21, 1:2)
  and a custom ratio such as `5:3` or `1.66`. "Find bars" in the Video group crops black
  bars automatically. Crop mode shows the picture turned and flipped as the
  output will be, and the crop, its shape lock (9:16 is upright on screen),
  x/y/w/h and the arrow keys work on it as shown.
- **Quality check**: about 1.5 s after the settings stop changing, a 2 s
  piece from the middle of the longest range is encoded with them (two passes
  when the job has two) and compared with the source by VMAF (0 to 100; needs
  ffmpeg with libvmaf). The output line shows "quality N"; under 88 a warning
  says what to expect and what helps. The piece reads 2 to 6 points under the
  full encode (measured on a fancam at 1, 2 and 4 MiB), so 88 is about 90 in
  the file. It waits while the queue encodes, and a result is kept for the
  same settings. Not for GIF, WebP, sound only, Cut only or Splits.
- **Output line**: above Encode (in Splits also beside its own Encode): the
  picture size, frame rate, sound or no sound, length and file size. In size
  limit mode the size is "up to" the bitrate's size (a simple picture comes out
  smaller); in quality mode it is known only after encoding, or "up to" the
  bitrate cap. The unit follows the size limit: a whole number of decimal MB
  (Discord's 20 MB = 20,000,000 bytes) shows MB, anything else MiB (4chan's
  4 MiB). Hover the line for the bitrates, bits per pixel and file name.
- **Size limit mode**: the video bitrate comes from the limit, the clip length
  and the audio bitrate, with two passes, in one attempt. The file (sound and
  video together) is aimed at 97.66% of the limit, which is what webm.py's `-l`
  aims for (it counts the limit in kilobits of 1024 bits and ffmpeg reads them
  as 1000); Settings > Files > Size limit > "Aim for" changes it, from 50 to
  100%. The encoder can land a little over or under the aim. With "Encode
  again when the file misses the limit" (off to start with), a file over the
  limit, or under 98% of it, is encoded again at a bitrate aimed at 99% of the limit (interpolated
  between earlier attempts when one was over and one under), at most 4
  attempts; the largest result that fits is kept.
- **Canvas** (Advanced > Canvas): the output's frame. Auto is the picture's
  own shape (the crop's, turned; with rotation keyframes, its shape at the
  first output frame). 9:16, 16:9, 1:1, 4:5 and Custom ratio (any W : H, such
  as 2.39 : 1) make the smallest frame of that shape that holds the picture,
  and Custom size sets it in pixels; Resolution and the
  size limit then scale the frame, keeping its shape. A picture of another
  shape than the frame fits in it whole (Picture: Fit) with black or a blurred
  copy of itself around it (Background), or covers it with the edges cut
  (Fill). The preview shows the frame with a thin edge. It applies to every
  clip, Batch too, but not to Splits (they have their own canvas) or while
  Follow has keyframes (the output is Follow's view). With ranges from other
  files every range is fitted with black around it. Remembered between runs;
  "Start from the preset" sets it back to Auto.
- **Resolution**: Auto (in size limit mode: the largest size, at least 540
  pixels on its short side, with about 0.10 bits per pixel for VP9 (0.07 AV1,
  0.15 H.264); if none has that, the 540 size; only for very small limits
  smaller), Source, Steps (output heights such as 720p, or
  widths), a percentage, or one exact edge with the other following the aspect
  ratio. In size limit mode each choice shows a good / fair / poor dot; the
  output line's tooltip shows bits per pixel. The step and percentage lists are in
  `config.toml`. A preset's largest picture size (4chan's 2048x2048) is shown
  under the resolution and can be removed.
- **Motion**: frame rate cap and speed (0.25x to 4x) are checked against your
  display's refresh rate (Settings, default 60 Hz). Speeds whose output plays
  evenly are listed and the speed slider snaps to them; a setting that judders
  or stutters is explained, with the nearest smooth speeds and caps as buttons.
- **Zoom** (Advanced tab): a slider with 1x in the middle. 1x is the crop (or
  the whole picture); right zooms in on its middle, up to 4x; with a crop, left
  shows more of the picture around it, until one side reaches the picture's
  edge. Double-click the slider or Reset for 1x. The zoom works like a crop:
  the picture area shows exactly what the output will, and the caption and
  watermark are not zoomed.
- **Follow** (Video tools under the timeline): a lane
  under the timeline with keyframes that move the zoomed view over the clip.
  Click the lane to add a keyframe (the playhead goes there, and the keyframe
  is selected), then drag the picture to aim the view. Dragging the picture
  moves the selected keyframes' view, or the whole path when none are selected
  (after a track nothing is selected, so a drag reframes the whole track
  without bending it); Ctrl+drag always moves the whole path, and Shift (held
  at any point in the drag) moves the view across only, keeping its height.
  "Go to this keyframe" (right-click a keyframe) moves the playhead there and
  selects it. The lane's own controls (Zoom (all), Track box, Track face,
  Track points) are in a row above it. Drag a keyframe to move it in time; double-click or
  right-click it to remove it. To work on several: drag on the lane to draw a
  box around them (Ctrl+drag adds to the selection), Ctrl+click adds a
  keyframe or takes it out, Shift+click selects from the last one clicked;
  then dragging one of them moves them all in time, dragging the picture moves
  their view, Backspace or Delete removes them and Esc clears the selection.
  The wheel over the lane zooms the timeline at the pointer (Shift+wheel pans).
  Crop (`C`) with a follow path shows the whole picture (turned as the view
  is at the playhead), held still while you crop, and the crop box is the
  view as it is now. Move it anywhere on the picture, shrink it, grow it up to
  the largest view Follow's zoom allows (the picture over the zoom), or pick
  an aspect such as 1:1 (the largest box of that shape, around the view's
  middle); moving the box moves the whole path by the same amount, so the
  tracking is kept. The area moves only with the playhead, or when the view
  would leave it. Between keyframes the view moves on a smooth
  curve that does not stop at each keyframe, and nothing overshoots a turning
  point. The lane's solid line is the view's centre across, the dashed line its
  centre down. Follow's view has the crop's shape (or the picture's, without a
  crop) and moves over the whole picture, not only inside the crop: with a
  1:1 crop the output is a square that goes wherever the keyframes say. Its
  size is that shape over Follow's own zoom (2x to start with). Each keyframe
  has its own zoom, and the view zooms smoothly between them (the lane's dotted
  yellow line, higher is closer, once the zooms differ); the Zoom (all) slider
  on the lane sets every keyframe at once. Clicking one keyframe selects it
  and fills the row under the lane with it: the keyframes beside it, its time
  (typed or a frame at a time), its zoom (a slider and the exact value, 1x to
  4x) and its turn; drag the picture to aim it. The row is there while the
  lane is shown, greyed out with no keyframe selected, so the lane does not
  move, and it never covers the picture. Esc or the close button clears it. The output's size is the widest
  view (the smallest zoom); closer moments are zoomed in from it. While the
  Follow lane is shown, the grid button at the bottom left of the picture
  draws rule-of-thirds lines over the output, for placing the subject. The
  sidebar's Global zoom is for the picture without Follow and is greyed out
  while Follow has keyframes. Keyframes can also turn the view (made by Track
  face and Track points, or set in the row).
  **Track face...** (on the lane): click on a face. OpenCV's face finder looks
  for it in every frame (the face nearest the one before), so a blink, a hand
  or a fast move does not lose it; the view stays on the face and turns to
  keep the eyes level. Each frame is first turned upright by the tilt found in
  the frame before, because the finder reads a tilted face as less tilted than
  it is. On a 4.4 s dance clip the eye line was off level by 11.4 degrees on
  average in the source (27.4 at the 95th percentile) and 2.2 (5.1) in the
  output; 4.4 s of 4K took about 11 s. Needs VitTrack installed (Settings >
  Tools > Tracking; it brings OpenCV), and fetches the face model (230 KB) the
  first time. **Track points...**: click one point (the view stays on it) or
  two (the view also turns to keep the line between them level), then Enter.
  The built-in point tracker matches a small patch around each point at three
  sizes per frame; two points are kept at a plausible distance and angle from
  each other. It can slide onto a nearby feature (an eye onto an eyebrow), so
  for a face Track face holds better.
  **Track box...** (on the lane): draw a
  box around the person on the picture; the app follows the box from the
  playhead to the end of the selected range. Track box, Track face and Track
  points never go past the selected range: when the playhead is outside it (or
  at its end), it moves to the range's start first, so you pick the person
  there and the whole range is followed. The view then moves like
  a camera operator would, not with every bob and sway: the person may sit
  off centre by up to 70% of the room between their box and the view's edge,
  and within that the camera holds still or pans evenly (on a 4.6 s dance
  clip: 3 keyframes, the face never left the view). With no keyframes yet,
  Follow's zoom is set so the box fills about 60% of the view, which leaves
  that room; at a closer zoom the camera has to follow more closely. It reads the video
  small and grey once, looks for the box near where it was in each frame (to a
  fraction of a pixel; it learns slowly as the person turns), and keeps the
  last position where something covers it. While the preview plays, the view
  is placed for the frame on screen. Remove takes the keyframes away, with Follow's zoom; Esc
  cancels drawing. The output
  is the size of the window it moves, not the whole picture enlarged. It
  applies to ranges of the open file (not Splits or a still picture).
- **Speed ramp**: Speed under the timeline shows a lane where the speed changes
  over the clip (0.25x to 4x, up is faster, 1x in the middle). Click to add a
  point, drag it (time and speed), double-click to remove it; right-click a
  point for 1/4x, 1/2x, 1x, 2x, 4x or "Move to the playhead". Between two
  points the speed changes evenly; before the first and after the last it
  stays at that point's speed. Speeds snap to common ones and times to range
  edges and the playhead (hold Alt for neither). With points, the ramp
  replaces the Speed setting; the preview plays at the ramp's speed, the sound
  follows it (pitch kept), and the output length, size and fades use it. The
  ramp is part of the file's edit (undo, and it comes back when the file is
  opened again). It is used for the editor's file, not in Batch or Splits.
- **Rotation keyframes**: Rotate under the timeline shows a lane where the
  picture's angle changes partway through the clip, for a phone video that
  goes sideways. The lane is a graph of the angle, higher is clockwise; its
  scale fits the keyframes, and a turn past 180° carries on to 270° instead of
  jumping to -90°. Before the first keyframe the Rotate setting applies. Click
  the lane to add a keyframe at that time and height; the row under the lane
  (there while the lane is shown, greyed out with no keyframe open) then
  shows the keyframes beside it, the time (typed or a frame at a time), the angle (quarter-turn buttons, or any angle
  typed), and Turn: At once (the angle changes on the keyframe's frame) or
  Smoothly (it turns from the previous keyframe's angle over the time between
  them, easing in and out, the shorter way round; drawn as a diamond). For a
  phone being turned, put a keyframe where the turn starts and one where it
  ends, and set the second to Smoothly. Click a keyframe to open it in the
  row, drag it to move it (a drag along the lane keeps its angle), Delete
  removes the open one, Esc or the close button clears the row.
  Right-clicking the lane gives a 90° turn either way at the playhead. Angles
  snap to quarter turns and 15° steps, times to range edges and the playhead
  (hold Alt for neither). The output keeps one frame size, the picture's shape
  at the first output frame, and crop mode shows the picture that way. A part
  at another angle either fits in the frame whole, with black around it
  (Fit, the default; black or a blurred copy around it), or fills it with the
  edges cut (Fill), set under Advanced > Canvas > Picture and Background, the
  same settings as for the canvas. The keyframes are part of the file's edit (undo, and they come back when the
  file is opened again). They are used for the editor's file, not in Batch
  or Splits, and not while Follow has keyframes (Follow turns its own view).
  Burned-in subtitles turn with the picture; the caption and the watermark
  stay upright.
- **Quality mode**: CRF on the codec's own scale, with an optional bitrate cap.
- **Codecs**: WebM with VP9, VP8 or AV1 (Opus audio, Vorbis with VP8); MP4 with
  H.264, HEVC or AV1 (AAC audio); GIF (one palette per clip, no sound). GIF has
  no bitrate setting, so in size limit mode the picture size is chosen to fit;
  animated WebP (libwebp, no sound) works the same way, with a quality setting
  in quality mode.
- **Audio only**: Format Audio saves the sound of the ranges as Opus, MP3 or
  AAC (.m4a), with speed, reverse, fades, volume and normalization. In size
  limit mode the bitrate is worked out from the limit.
- **Sound files**: an MP3, M4A, FLAC or other sound file opens like a video.
  Format Audio cuts it; a video format makes a video of the sound with a still
  picture (Basic > Picture, or the file's embedded cover).
- **Cut only (no re-encode)**: copies one range's video and audio as they are
  into WebM or MP4, when the source's codecs fit that container. Fast and
  lossless, but the clip starts on the key frame at or before the in point, and
  crop, resolution, speed and filters do nothing.
- **Size field**: a number is MiB; `10 MB` means 10,000,000 bytes, and KB, GB,
  KiB, GiB work too. Up and Down change it by 0.5 MiB.
- **Filters**: deinterlace, denoise, stabilize, interpolation (new
  in-between frames below 1x speed), HDR to SDR tone mapping, rotate, flip
  horizontal and vertical, reverse, boomerang (forward then reverse), fade in
  and out.
- **Stabilize** uses the method set in Settings > Tools > Stabilization.
  vid.stab (when ffmpeg has it, the default) makes an extra pass over each
  range to work out how the camera moved, then moves every frame onto a path
  smoothed over a second on each side and zooms in a little to hide the
  edges. deshake (in every ffmpeg) is one pass and only takes out small
  jitter. Test, next to the choice, shakes a picture by a known amount and
  shows how much of it the method removes: vid.stab 1.4 (ffmpeg builds from
  August 2026 on) removed about 90%, older vid.stab about half, deshake about
  a quarter. ffmpeg 8.1 with vid.stab before 1.4 damages the picture (FFmpeg
  ticket 22595); the app passes vid.stab a copy of each frame, which avoids it.
  **Gyroflow** (a separate program; Install Gyroflow downloads it) works before
  the encode: the stretch from the first range's start to the last range's end
  is cut out, Gyroflow works out from the picture how the camera turned (in 3D,
  with the line-by-line wobble of phone cameras) and renders a steadied copy as
  ProRes, and the encode uses that copy. It needs temporary disk space (about
  1 GB per minute of 1080p) and a step about as long as the stretch; it removed
  about two thirds of the test shake. Splits use vid.stab or deshake instead;
  Frame (S) and the quality check show the picture without it.
- **Interpolation** (Settings > Tools > Interpolation) chooses how the
  Interpolation filter makes the in-between frames of slow motion (speeds
  below 1x, and the slow parts of a speed ramp):
  - **Built-in** (ffmpeg's minterpolate): block motion estimation in the
    encode itself. Nothing to install; slow, and fast motion shows warped
    edges.
  - **RIFE** (model 4.26, run by TNTwise's rife-ncnn-vulkan, MIT): a neural
    network for in-between frames, on the graphics card through Vulkan.
    Install RIFE downloads the release from GitHub (about 830 MB, it holds
    every model) and keeps the program and one model (about 20 MB). The check
    after installing makes one in-between picture and lists the graphics cards
    it found. Before the encode, the stretch from the first range's start to
    the last range's end is decoded, RIFE fills it to the rate the slowest
    part needs (2x at 0.5x speed, 5 frames for every 2 at 0.4x), and the
    encode takes its frames from that near-lossless copy, as from a faster
    camera. The source frames come through unchanged; only the new ones are
    made by the model. Pictures are passed to RIFE about 1 GB at a time, so
    long clips do not need more temporary space than short ones (plus the
    copy). On an RTX 4070 laptop GPU: about 30 frames a second at 1080p, 6 at
    4K; a 3 s 720p range at 0.5x took 21 s including the encode. RIFE needs
    about 1 GB of the graphics card's memory at 1080p and 4 GB at 4K; when
    other programs (ComfyUI, games) hold so much that it runs out, the job
    stops with a message saying so. HDR clips need Tone map on. Splits and
    joined files use the built-in method.
- **Tracking** (Settings > Tools > Tracking) chooses what Follow's Track uses:
  - **Built-in**: compares the box's picture frame by frame on a small grey
    copy. Nothing to install.
  - **VitTrack**: OpenCV's small neural tracker. Install VitTrack makes a
    Python environment for comfywebm alone (about 250 MB, 30 s here). On a
    4.6 s 4K dance clip it took 5 s for every frame and its box grew and shrank
    with the face.
  - **SAM 2** (Meta's SAM 2.1): follows the person's outline, not a box of
    pixels, and reports the outline's middle, kept as far from your box's
    centre as on the first frame. Turns, arms and people passing in front
    throw it off least. Install SAM 2 installs PyTorch (built for CUDA when
    there is an NVIDIA card: about 5 GB; otherwise about 1 GB) and the model
    (the small one with a graphics card, the tiny one without). It looks at 15
    frames a second with a graphics card and 10 without (the camera path is
    worked out on 10 a second). On an RTX 4070 laptop GPU: installed in 7
    minutes (3 GB), 4.6 s of a 4K 60 fps clip tracked in 17 s, 2.7 s of a 4K
    group dance in 8 s. On a laptop processor each frame took about 7 s.
  - The installs use uv (Astral's Python installer), which fetches its own
    Python into the app's tools folder; no Python on the system is used or
    changed. Before installing, the app checks there is enough free space.
    Remove deletes the environment, and with the last tracker also uv, its
    Python and its cache.
  - **Test** follows a square moved along a known path in a 4 s clip and says
    how far off the tracker was, in pixels.
  - A tracker that is chosen but not installed falls back to the built-in one.
- **Caption**: text drawn on the picture, at the top or bottom edge or
  anywhere (Custom: drag it on the player, or type the position across and
  down in percent), sized as a share of the output height. Font (any installed font, or a .ttf/.otf file), text
  color, outline color and outline width (none, thin, normal, thick); the
  default is white bold sans with a black outline. The look is remembered
  between runs; the text is cleared when another file opens. Shown on the
  player while editing.
- **Watermark**: an image over the picture, sized as a share of the output
  width, with opacity. Placed in a corner, anywhere (Custom: drag it on the
  player; dragging it in corner mode also switches to Custom), or tiled over
  the whole picture with tight, normal, wide or sparse spacing. Rotation
  from -90 to 90 degrees; with Tile the whole grid turns, so the rows run
  diagonally. Remembered between runs and used for batch files too.
- **Adjustments**: temperature and tint (white balance, ffmpeg
  `colorchannelmixer`), brightness, contrast, saturation, gamma, hue, and a master
  curve with draggable points (ffmpeg `eq`, `hue` and `curves`). **Auto**
  measures 12 frames of the ranges and sets temperature, tint, and for a flat
  or clearly too-bright picture contrast, brightness and gamma; saturation, hue
  and the curve stay. The light's colour comes from the method in Settings >
  Tools > Auto color (Combined by default; Grey-Edge, Grey Pixels, White Patch,
  Shades of Grey, Grey World); a cast within 3.5 degrees of neutral is left
  alone. They show on
  the picture while editing; the preview is close to but not exactly the
  encode, so Sample shows the real result. Hold the eye (Original) at the top,
  or hold `\`, to see the picture without them; letting go shows them again.
  Each row has a reset
  button (or double-click the slider); Reset all clears every one.
- **File info**: a sidebar tab with what is in the open file: container,
  bitrates, codec and profile, frame rate and count, pixel format, color tags,
  audio and subtitle tracks. Copyable as text.
- **Audio**: off, or one track with bitrate, volume in dB and loudness
  normalization. Music: a sound file that replaces the source's sound or is
  mixed under it, with its own level and start point; it is cut to the
  output's length and faded with the clip.
- **Subtitles**: burn in a text subtitle track from the file, or an external
  `.srt` / `.ass` file. Timing follows the cut; a delay moves the subtitles
  later or earlier, and the font size can be set.
- **Preview**: a file the player cannot open gets a preview copy. When its
  streams can be decoded (H.264, VP9 or AV1 with AAC, MP3 or Opus, as in most
  MKV and TS files) they are copied into an MP4 at full resolution in seconds;
  otherwise, or when that copy does not play, a 480p H.264 copy is made.
  Encoding always reads the original.
- **Sample**: encodes 3, 6 or 10 seconds with the current settings, from the
  selected range's In point (from the playhead when there are no ranges), and
  plays it in a loop, with its size and bitrate; "Compare with the source"
  shows the source next to it. The dialog fills the window's height and the
  pictures are scaled to fit it, without scrolling.
- **Frame** (the picture button at the bottom right of the picture, or `S`):
  saves the frame at the playhead as a full-resolution PNG, with the
  crop applied. Shift+S (or Shift+click) saves it as the encode sees it, with
  the filters, adjustments, rotation and output size.
- **Queue**: its own tab next to the editor (`Q` switches). Jobs run one at a
  time, with progress, pass and attempt, ETA, and for finished jobs the size,
  an over-limit mark, Play, Reveal and Copy path; "Clear finished" empties the
  list. While jobs run or wait, the Queue tab shows a badge with their count
  and the running job's percentage; jobs that finish while the editor is shown
  are counted on the badge until the queue is opened. The badge is orange
  while a job encodes, grey while jobs wait in a paused queue, green when jobs
  finished and red when one failed. Add to queue (`Ctrl+Enter`) leaves a job
  waiting; Settings > Files > Queue can make it start the queue instead.
  The taskbar shows the progress of the running job. The list is saved and
  comes back after a restart: a job that was encoding when the app closed is
  marked "Interrupted", and waiting jobs wait for Start. Retry (or "Encode
  again") puts a finished job back in the queue, Edit opens its source in the
  editor with its ranges and crop, waiting jobs move up and down, and "Pause
  after this" stops when the running job ends. Each finished file is read back
  with ffprobe and compared with the plan (video, audio, picture size, length).
  Closing the app stops any running ffmpeg or yt-dlp.
- **Presets**: platform presets (below) and your own, each a commented `.toml`
  file in the config folder that can be edited by hand ("Reload config" reads
  them again). Save, overwrite, rename, delete, restore the platform presets,
  import and export as JSON.
- **Sidebar**: a Basic tab with the everyday settings and an Advanced tab with
  the encoder, filters, audio level, subtitles, metadata, extra arguments and
  the ffmpeg command (copyable). The Advanced tab shows how many of its
  settings are changed.
- **Themes**: Comfy Dark (default), Nord Frost, Gruvbox Retro, Catppuccin
  Mocha and Phosphor. Each changes shapes, fonts, borders and shadows as well as
  colors. Custom: pick 13 colors, corner radius, font and light or dark, start
  from any preset, and import or export the palette as a JSON file to share.
- **Notifications**: finished, over-limit and failed encodes (and saved frames,
  downloads) show in a stack at the top right, newest on top, each fading after
  a few seconds; the x closes one at once.
- **Help**: every setting explains itself on hover.
- The window behaves like an app: no browser context menu (text fields get
  the app's own menu: undo, redo, cut, copy, paste, delete, select all), no
  browser keys such as Find, Print, Reload or zoom,
  hover text in the theme, and the window's size and position are kept between
  runs. The empty state lists the five most recent files. `?` lists every key.
- Output files never overwrite an existing file; a number is added instead.
  Metadata and chapters from the source are dropped.

## Keys

Keys do nothing while a text field has focus.

| key | action |
| --- | --- |
| Space | play / pause (in Splits: the preview) |
| Left / Right | seek 1 s back / forward |
| Shift + Left / Right | seek 5 s |
| `,` / `.` | one frame back / forward (also `<` / `>`; the mouse wheel over the player does the same). The frame shown is the one a range starting there begins with; "Loading frame..." on the picture means it is not shown yet |
| `PgUp` / `PgDn` | the previous / next keyframe on the lanes shown (Follow, Rotate, Speed); an open keyframe row follows |
| `I` / `O` | set the start / end of the range under or nearest the playhead |
| Shift + `I` / `O` | jump to the start / end of the selected range |
| `N` | add a range at the playhead |
| Delete / Backspace | remove the selected Follow keyframes, or the selected range (when there is more than one) |
| `L` | loop the selected range |
| `M` | mute / unmute the preview (also the speaker at the bottom right of the picture; its slider above it, or the wheel over it, sets the volume) |
| `F` | full screen: the picture over the whole screen, without the sidebar and timeline (also the button at the top right of the picture); `F` or Esc leaves |
| `\` (hold) | adjustments: the original picture while held (also the eye in Advanced > Adjustments) |
| `C` | crop mode on / off |
| Enter | leave crop mode, keeping the crop |
| Esc | leave crop mode, putting the crop (and the aspect lock and a follow path it moved) back as it was; otherwise leave full screen |
| Arrows (crop mode) | move the crop 1 px; with Shift 10 px |
| Alt + arrows (crop mode) | resize the crop |
| `P` | sample: encode 3 s at the playhead |
| `S` | save the current frame as PNG |
| Ctrl + Z | undo a change to the ranges, their order or the crop |
| `H` | the History panel: every edit, click one to go back to it |
| Ctrl + Shift + Z, Ctrl + Y | redo |
| Ctrl + wheel over the timeline | zoom the timeline; the wheel alone pans while zoomed |
| Ctrl + drag a range | move it, keeping its length (a plain click or drag seeks) |
| Shift + drag the picture (Follow) | move the view across only |
| Ctrl + drag the picture (Follow) | move the whole path |
| `Z` / Shift + `Z` | zoom the timeline to the selected Follow keyframes or range / show the whole file |
| `?`, F1 | list of keys |
| `Q` | switch between the editor and the queue |
| `B` | switch between the editor and the batch |
| Ctrl + O | open a file |
| Ctrl + U | open a web link |
| Ctrl + E | encode |
| Ctrl + Enter | add to the queue |
| Ctrl + W | close the file and go back to the start page with the recent files (also the × beside the file name); its edit is kept for when it is opened again |

Pasting a link while no text field has focus opens it in the web link dialog.

## Built-in presets

Limits checked on 2026-11-15. The 4chan numbers are from
`https://a.4cdn.org/boards.json`. Discord's are from its "File Attachments FAQ"
(the free limit is 20 MB since August 2026; whether Discord counts 10^6 or 2^20
bytes per MB was not confirmed, so the presets use 10^6). X's are from the media
best practices page on `docs.x.com`. 4chan's 2048x2048 picture limit and whether
4chan accepts MP4 were not confirmed; the 4chan presets stay WebM.

MiB limits are binary: 1 MiB = 1,048,576 bytes.

Mokachan takes files up to 100 MiB (`"maxSize": 100` in
`https://mokachan.cafe/json/config`, checked 2026-11-26; meguca counts it in
MiB) with any codec, sound and length; awoo takes up to 512 MB (from the
owner). A size limit preset would fill those limits even for a short clip, so
both are quality presets; a normal clip comes out far under the limit, but a
very long one at a large size can pass 100 MiB. Both are added once to an
existing presets folder; delete one and it stays deleted.

| preset | container, codec | limit | audio | picture | longest clip |
| --- | --- | --- | --- | --- | --- |
| 4chan (4 MiB, no sound) | WebM, VP9 | 4,194,304 bytes | none | at most 2048x2048, auto size | 120 s |
| 4chan /b/ /bant/ (2 MiB, no sound) | WebM, VP9 | 2,097,152 bytes | none | at most 2048x2048, auto size | 120 s |
| 4chan /gif/ (4 MiB, sound) | WebM, VP9 | 4,194,304 bytes | Opus 96 kbps | at most 2048x2048, auto size | 300 s |
| 4chan /r/ /wsr/ (4 MiB, sound) | WebM, VP9 | 4,194,304 bytes | Opus 96 kbps | at most 2048x2048, auto size | 120 s |
| 4chan /wsg/ (6 MiB, sound) | WebM, VP9 | 6,291,456 bytes | Opus 96 kbps | at most 2048x2048, auto size | 400 s |
| Mokachan (quality, sound) | WebM, VP9 | CRF 30 | Opus 128 kbps | source | none |
| awoo (quality, sound) | WebM, VP9 | CRF 30 | Opus 128 kbps | source | none |
| Discord (20 MB) | MP4, H.264 | 20,000,000 bytes | AAC 128 kbps | auto size | none |
| Discord Nitro Basic (50 MB) | MP4, H.264 | 50,000,000 bytes | AAC 128 kbps | auto size | none |
| X / Twitter | MP4, H.264 | CRF 20 | AAC 128 kbps | at most 1280x1280, 60 fps | 1200 s |
| Quality WebM | WebM, VP9 | CRF 30 | Opus 128 kbps | source | none |
| Quality MP4 | MP4, H.264 | CRF 20 | AAC 160 kbps | source | none |
| GIF (4 MiB) | GIF | 4,194,304 bytes | none | at most 640x640, 15 fps, auto size | none |

The longest clip is advisory: the app warns when the output is longer.

Every built-in preset uses Best effort and two passes (Advanced > Encoder).
Two passes only change VP9 and VP8 in quality (CRF) mode; size limit mode
always uses two passes, except with AV1, which has one.

Formats and codecs the preset's site does not accept are grayed out in the
sidebar, with the reason on hover; the site is read from the preset's name, so
your own presets named "4chan ..." or "X ..." get the same rules. 4chan: WebM
with VP8 or VP9, MP4 with H.264 and GIF are allowed; AV1, HEVC, WebP and
sound-only files are not. X: MP4 with H.264 and GIF. Sources (2026-11-18):
community guides (4chan's own FAQ was not found), which say 4chan refuses AV1
and takes MP4 only with H.264 and AAC; X's MP4 with H.264 and AAC.

## Requirements

- **ffmpeg** and **ffprobe**, with libvpx, libopus and libvorbis for WebM,
  libx264, libx265 and aac for MP4, libsvtav1 for AV1, libass for subtitles and
  zscale (libzimg) for tone mapping, and vid.stab for the better Stabilize.
  The "full" Windows builds from
  [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) and
  [BtbN](https://github.com/BtbN/FFmpeg-Builds/releases) have all of them.
- **yt-dlp**, only for web links: <https://github.com/yt-dlp/yt-dlp/releases>.

The app can install both itself: **Install ffmpeg** and **Install yt-dlp** in
Settings > Tools, and on the screen that says one is missing. On Windows and
Linux, Install ffmpeg downloads BtbN's newest release-branch GPL build (about
190 MB, with vid.stab 1.4); on macOS it runs `brew install ffmpeg-full`
(Homebrew's plain `ffmpeg` has no vid.stab), which needs Homebrew. Install
yt-dlp downloads the newest yt-dlp release (23 to 41 MB). The files go to a
`tools` folder in the app's local data folder (`data/tools` for the portable
copy), the setting for the program is pointed at them, and nothing else on
the computer changes: other programs keep the ffmpeg they have. Update
fetches the newest release again and Remove deletes the copy and clears the
setting. The macOS paths of these buttons have not been tried.

comfywebm looks for each program in this order: the path set in Settings (a
file or a folder), the folder of the comfywebm executable, then `PATH`, then
on macOS Homebrew's and MacPorts' folders (`/opt/homebrew/bin`,
`/usr/local/bin`, `/opt/local/bin`) and on Linux `/usr/local/bin`,
`/snap/bin` and `~/.local/bin`. When one is missing, the app says which and
offers to install it.
Codecs that your ffmpeg lacks are disabled in the codec list.

Extra yt-dlp arguments, for example `--cookies-from-browser firefox`, can be
set in Settings. yt-dlp runs with `--ignore-config`, so your own yt-dlp config
file does not apply.

## Files

The Windows portable copy (a file named `portable` beside `comfywebm.exe`)
keeps all of the below in `data` beside the exe instead: `data/config`,
`data/cache` and `data/webview` (the remembered options, theme and recent
files).

- Settings: `settings.json` in the app config folder (`%APPDATA%\com.comfywebm.app`
  on Windows, `~/.config/com.comfywebm.app` on Linux,
  `~/Library/Application Support/com.comfywebm.app` on macOS).
  Settings > Settings file: Import and Export (one JSON file with the
  settings of all three tabs, including the appearance values that are kept
  in the webview; presets are not in it), Show in folder, Open in editor (the
  program set for .json files, else Notepad on Windows) and Reload (reads
  settings.json again after editing it by hand). An imported file is saved
  at once; your presets and last chosen preset are kept. Settings > Files >
  Recent files turns the start screen's recent files list off (which also
  clears it) or on.
  Settings > Look > Sidebar makes the sidebar resizable by dragging its
  left edge (off by default; off, it has its standard width). Settings > Look
  > Timeline does the same for the timeline: drag its top edge up to make the
  track taller, with bigger thumbnails and waveform (up to 240 px; the
  picture keeps at least 160 px; double-click the edge for the standard
  height).
- `config.toml` in the same folder: the resolution steps (heights and widths),
  percentages, frame rate caps and audio bitrates the app offers, and whether
  steps are heights or widths by default. Written once with comments; edit it
  and press "Reload config" (the pencil button next to the preset list).
- `presets/platform/*.toml` and `presets/saved/*.toml`: one preset per file.
  Presets saved in `settings.json` by older builds are moved to
  `presets/saved` on start.
- Downloads opened for editing, preview copies, samples and timeline pictures:
  the app cache folder (`%LOCALAPPDATA%\com.comfywebm.app` on Windows). The
  download folder can be changed in Settings. Settings shows the cache size and
  can clear it; preview copies and timeline pictures over 4 GiB are deleted at
  start, oldest first.
- The queue: `queue.json` in the app config folder.
- "Download only" files: your Downloads folder, or the folder set in Settings.
- Window size and position: `window.json` in the app config folder.
- The theme, the display refresh rate, the sidebar tab, recent files and the
  last option values are kept in the webview's local storage, per machine.
- On start the app takes the last used preset's values, and speed, playback,
  fades, sound volume and normalize, stabilize, denoise, slow motion, separate
  files and the watermark go back to their defaults (the watermark's place,
  size and the caption style are kept). Settings > Files > On start > "Keep the
  last options" brings back everything as it was instead.
- Opening a file you edited before (the last 40 are kept, in local storage)
  brings it back as it was left: its edit (ranges, order, crop, Rotate and the
  rotation keyframes, flips, adjustments, speed ramp, follow path, zoom) and
  its own settings (speed, direction, fades, filters, sound track and volume,
  subtitles, caption, title, file name, canvas), whatever On start did. A
  message says what came back; Ctrl+Z removes the edit. Settings > Files >
  Opening a file again: "The edit only" leaves out the settings, "Start clean"
  brings back neither.
- Output goes to the Desktop by default; the Output group in the sidebar (or
  Settings) switches to beside the source file or another folder. A folder set
  in 1.1.0 or earlier keeps being used. Output names follow the name template in
  Settings; the tokens are `{name}`, `{start}`, `{end}`, `{codec}`, `{height}`,
  `{date}` and `{preset}`. `{preset}` is the platform (the preset name's first
  word) and the size limit, as `4chan-4MiB` or `Discord-20MB`; a limit that is
  not a whole number of MiB or MB is written in MiB to 2 decimals, and a
  preset without a size limit gives the platform alone.

## Privacy

- No account and no analytics. The app's own network use:
  - **Update check**: at start (unless turned off in Settings > Look >
    Updates) and when you press Check now, it downloads `latest.json` from
    this repository's latest GitHub release. GitHub sees your IP address and
    the request; nothing about you, your files or your settings is sent. When
    you press Update now, it downloads the installer from the same release.
  - **yt-dlp** for a link you enter, and the thumbnail the site gives for it
    in the Open URL dialog.
  - **Install ffmpeg / yt-dlp**, only when you press them: the GitHub API
    (`api.github.com`) for the newest release of BtbN/FFmpeg-Builds or
    yt-dlp/yt-dlp, then that release file from GitHub.
  - "Full changelog" in the update notice opens in your browser.
- "Cookies from browser" in Settings passes `--cookies-from-browser` to
  yt-dlp, which then reads that browser's cookies for the sites you download
  from. comfywebm does not read or keep them, and they are never written into
  presets, themes or the queue.
- Error text shown in the app replaces passwords and sign-in tokens in links
  with `***`, so it can be pasted into a bug report.
- The app's web page (the webview) reads files only from the app's cache
  folder, files you pick in a dialog or drop, and media files the app opens
  (for example from recent files or the queue), and it opens only folders
  and media files in other programs. It still controls settings that run
  programs: the ffmpeg and yt-dlp locations and the extra ffmpeg and yt-dlp
  arguments.
- Settings > Files: Clear deletes preview copies, samples and timeline
  pictures; Clear downloads also deletes the cache's download folder ("Download
  and edit" files, unless the download folder was changed). "Download only"
  files and your outputs are never deleted by the app.
- A settings.json or queue.json the app cannot read is renamed to
  `<name>.bad-<time>` and kept, and the app says so at start.

## Questions

**The preview looks different from the encoded file.** The player shows the
source (or a preview copy). Rotation, flips and adjustments are drawn on top
of it approximately; speed, filters, fades and the encoder's compression are
not shown. Sample (`P`) encodes 3 seconds with the real settings, and
"Compare with the source" shows both.

**Why does an encode run more than once?** Only with Settings > Files > Size
limit > "Encode again when the file misses the limit" on. The first attempt
rarely lands exactly on the limit; a file over it, or under 98% of it, is then
encoded again at a corrected bitrate, at most 4 times, and the largest file
under the limit is kept. The queue shows the attempt number. Off (the
default), there is one attempt aimed at 97.66% of the limit (Settings > Files >
Size limit > "Aim for").

**The file came out over the limit.** The file is kept and marked "over
limit". Turn on "Encode again when the file misses the limit", or shorten the
clip, lower the resolution or frame rate, turn off the sound, or choose AV1.
Retry in the queue runs it again.

**There is no sound.** Check the Audio group: presets for boards without sound
turn it off. Boomerang, GIF and WebP have no sound.

**A download fails.** The Open URL dialog shows a hint for common yt-dlp
errors. Sites that need an account work with "cookies from browser" in
Settings. Update yt-dlp often (`yt-dlp -U`); sites change.

**ffmpeg is not found.** Press Install ffmpeg on that screen (or in Settings >
Tools). To use a copy you already have, put it on `PATH`, put `ffmpeg` and
`ffprobe` beside the app, or set the folder in Settings and press "Search
again".

**A job was "Interrupted".** The app closed while it was encoding. Retry puts
it back in the queue; it starts from the beginning.

## Building from source

You need Rust (stable), Node.js 20 or newer, and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your
platform (WebView2 on Windows, WebKitGTK on Linux).

```sh
npm install
npm run tauri dev                         # development build with hot reload
npx tauri build                           # release build and installers
npx tauri build --debug --no-bundle       # debug executable only, in target/debug
```

Linux also needs the WebKitGTK packages, on Debian and Ubuntu:
`sudo apt install libwebkit2gtk-4.1-dev librsvg2-dev patchelf`.

On Windows, `npx tauri build` writes `target/release/comfywebm.exe` and the
NSIS installer `target/release/bundle/nsis/comfywebm_1.2.6_x64-setup.exe`.
`src-tauri/tauri.windows.conf.json` limits the Windows bundle to NSIS, so no
WiX download is needed; Linux and macOS use the targets in `tauri.conf.json`.

With the `x86_64-pc-windows-gnu` toolchain, the executable loads
`WebView2Loader.dll` at run time. The build copies it to `target/debug` or
`target/release`, and the NSIS installer includes it. Keep it in the same
folder as `comfywebm.exe` when you move the executable by hand.

Releases and in-app updates: see [scripts/README.md](scripts/README.md).

Checks:

```sh
npm run check                             # Svelte and TypeScript
cargo test -p comfywebm-engine            # engine unit tests
bash scripts/smoke.sh                     # short real encodes of generated clips
```

`scripts/smoke.sh` generates its test clips with ffmpeg in a temporary folder
and prints one PASS or FAIL line per case (VP8, AV1, HEVC two-pass, H.264 CRF,
reverse, boomerang, audio filters, rotate, subtitles, deinterlace, speed, tone
mapping, cancel).

## Credits

comfywebm takes ideas from these projects.

- [WebMConverter](https://github.com/nixxquality/WebMConverter): filter options
  in a GUI, showing the ffmpeg command, presets, crop keys.
- [webm.py](https://github.com/Kagami/webm.py): bitrate from the size limit,
  two-pass VP9 with Opus, burned-in subtitles, encoder settings.
- [mpv-webm](https://github.com/ekisu/mpv-webm): marking start and end while
  watching, drawing the crop on the picture, target file size.
