//! A timeline of several files (`EncodeSpec::clips`), one after another. Every
//! time in such a job (ranges, keyframes) is timeline time; here each range is
//! split at the joins into ranges of the files, with where each file starts.

use crate::plan::resolve_segments;
use crate::spec::{Clip, EncodeSpec, MediaInfo, Segment};

/// A piece of a range shorter than this is an edge that fell a hair over a join.
const SLIVER: f64 = 0.01;

/// The job is on a timeline of several files.
pub fn on(spec: &EncodeSpec) -> bool {
    spec.clips.len() > 1 && spec.layout.is_none()
}

/// The timeline's length.
pub fn total(clips: &[Clip]) -> f64 {
    clips.iter().map(|c| c.duration).sum()
}

/// `first` (the probe of `input`) as the job's source: with several files, as long as the timeline.
pub fn info(spec: &EncodeSpec, first: MediaInfo) -> MediaInfo {
    if on(spec) { MediaInfo { duration: total(&spec.clips), ..first } } else { first }
}

/// A range of one file: `start`..`end` in the file's time; the file starts at `at` on the timeline.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Piece {
    pub clip: usize,
    pub start: f64,
    pub end: f64,
    pub at: f64,
}

/// The job's ranges (none = the whole timeline) as pieces of its files, in output order.
pub fn pieces(spec: &EncodeSpec) -> Result<Vec<Piece>, String> {
    if let Some(c) = spec.clips.iter().find(|c| !(c.duration.is_finite() && c.duration > 0.0)) {
        return Err(format!("The length of {} is not known, so it cannot be joined.", c.path));
    }
    let mut out = Vec::new();
    for (s, e) in resolve_segments(&spec.segments, total(&spec.clips))? {
        let mut at = 0.0;
        for (clip, c) in spec.clips.iter().enumerate() {
            let (a, b) = (s.max(at), e.min(at + c.duration));
            if b - a >= SLIVER {
                out.push(Piece { clip, start: a - at, end: b - at, at });
            }
            at += c.duration;
        }
    }
    if out.is_empty() {
        return Err("The ranges are too short.".into());
    }
    Ok(out)
}

/// The job with its ranges split per file (`segments` and `segment_sources`), the first
/// file's own probe, where each range's file starts on the timeline, and whether it fills the frame.
pub fn expand(spec: &EncodeSpec, info: &MediaInfo) -> Result<(EncodeSpec, MediaInfo, Vec<f64>, Vec<bool>), String> {
    let pieces = pieces(spec)?;
    let mut s = spec.clone();
    s.segments = pieces.iter().map(|p| Segment { start: p.start, end: p.end }).collect();
    s.segment_sources = pieces.iter().map(|p| Some(spec.clips[p.clip].path.clone())).collect();
    s.clips.clear();
    let first = spec.clips.iter().find(|c| c.path == spec.input).map_or(info.duration, |c| c.duration);
    Ok((s, MediaInfo { duration: first, ..info.clone() }, pieces.iter().map(|p| p.at).collect(), pieces.iter().map(|p| spec.clips[p.clip].fill).collect()))
}

/// The file at timeline time `t` and the time in it; a join belongs to the file that starts there.
pub fn file_at(spec: &EncodeSpec, t: f64) -> (String, f64) {
    let mut at = 0.0;
    if on(spec) {
        for (i, c) in spec.clips.iter().enumerate() {
            if t < at + c.duration - 1e-6 || i + 1 == spec.clips.len() {
                return (c.path.clone(), t - at);
            }
            at += c.duration;
        }
    }
    (spec.input.clone(), t)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(ranges: &[(f64, f64)]) -> EncodeSpec {
        let mut s: EncodeSpec =
            serde_json::from_str(r#"{"input":"a.mp4","codec":"vp9","rate":{"mode":"crf","crf":30,"maxBitrateK":null},"effort":"fast"}"#).unwrap();
        s.clips = [("a.mp4", 4.0), ("b.mp4", 3.0), ("c.mp4", 5.0)].map(|(p, d)| Clip { path: p.into(), duration: d, fill: false }).to_vec();
        s.segments = ranges.iter().map(|&(start, end)| Segment { start, end }).collect();
        s
    }

    #[test]
    fn ranges_split_at_the_joins() {
        let p = |clip, start, end, at| Piece { clip, start, end, at };
        // no ranges: every file whole
        assert_eq!(pieces(&job(&[])).unwrap(), [p(0, 0.0, 4.0, 0.0), p(1, 0.0, 3.0, 4.0), p(2, 0.0, 5.0, 7.0)]);
        // over a join, and in output order
        assert_eq!(pieces(&job(&[(8.0, 9.0), (3.0, 5.0)])).unwrap(), [p(2, 1.0, 2.0, 7.0), p(0, 3.0, 4.0, 0.0), p(1, 0.0, 1.0, 4.0)]);
        // a hair over the join is not a piece
        assert_eq!(pieces(&job(&[(1.0, 4.001)])).unwrap(), [p(0, 1.0, 4.0, 0.0)]);
    }
}
