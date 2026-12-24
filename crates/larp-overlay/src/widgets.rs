//! The pieces the panels share, each drawn into a rectangle it is given.

use crate::canvas::Canvas;
use crate::geometry::{Point, Rect};
use crate::text::{self, Face, TextStyle};
use crate::theme::{Rgb, Theme};
use crate::{KeyHint, Vram};

const CONTROL_RADIUS: f32 = 7.0;
const BORDER: f32 = 1.0;
const WHITE: Rgb = Rgb::hex(0xffffff);

fn centered(canvas: &mut Canvas, rect: Rect, label: &str, style: TextStyle, colour: Rgb) {
    // Allow for rounding when the view adds padding and we subtract it.
    let label = text::fit(label, style, rect.width + 0.001);
    let x = rect.center().x - text::measure(&label, style) / 2.0;
    let y = text::baseline(rect.center().y, style);
    canvas.text(Point::new(x, y), &label, style, colour);
}

/// The LarpRTX mark (the RT logo), `size` wide, in its own colours.
pub fn logo(canvas: &mut Canvas, _theme: &Theme, at: Point, size: f32) {
    // Traced from launcher/src-tauri/icons/source/larprtx-512.png, in its
    // 512-pixel coordinates: the square, the R and T, then the cut in the R.
    const SQUARE: &[&[(i16, i16)]] = &[
        &[(91, 6), (90, 7), (77, 8), (64, 12), (46, 21), (34, 30), (20, 45), (14, 54), (7, 68), (1, 92), (1, 420), (2, 421), (3, 431), (8, 446), (14, 458), (21, 468), (38, 484), (55, 495), (77, 503), (89, 504), (90, 505), (423, 505), (424, 504), (440, 502), (449, 499), (462, 493), (479, 481), (493, 466), (505, 445), (509, 433), (511, 423), (511, 414), (512, 413), (512, 302), (511, 301), (512, 297), (512, 99), (511, 98), (510, 84), (505, 67), (499, 55), (490, 42), (478, 29), (464, 19), (440, 9), (431, 7), (424, 7), (423, 6)],
    ];
    const GLYPH: &[&[(i16, i16)]] = &[
        &[(308, 97), (308, 98), (311, 99), (315, 99), (327, 103), (340, 109), (356, 120), (367, 132), (377, 146), (384, 160), (391, 182), (391, 184), (389, 183), (385, 175), (372, 158), (357, 142), (339, 128), (317, 116), (304, 111), (286, 107), (273, 107), (297, 117), (311, 127), (323, 140), (332, 152), (340, 167), (345, 181), (348, 197), (348, 214), (339, 194), (333, 185), (331, 184), (331, 206), (327, 223), (320, 238), (314, 247), (301, 260), (346, 261), (346, 265), (342, 279), (341, 288), (339, 293), (338, 302), (334, 316), (334, 321), (332, 326), (331, 335), (329, 340), (328, 349), (326, 354), (324, 368), (322, 373), (321, 382), (316, 402), (392, 402), (422, 259), (472, 258), (474, 253), (475, 242), (479, 225), (467, 212), (455, 203), (439, 193), (419, 184), (439, 184), (454, 188), (466, 194), (466, 193), (459, 183), (445, 168), (429, 157), (417, 152), (430, 152), (443, 156), (455, 162), (473, 176), (482, 190), (484, 191), (482, 182), (476, 170), (467, 158), (458, 148), (436, 132), (416, 122), (407, 120), (421, 119), (422, 120), (427, 120), (439, 123), (452, 128), (463, 134), (471, 140), (486, 156), (494, 99)],
        &[(88, 110), (86, 113), (82, 135), (78, 148), (71, 183), (59, 231), (59, 235), (57, 240), (57, 244), (52, 262), (52, 266), (47, 284), (47, 288), (42, 306), (41, 315), (39, 320), (39, 324), (37, 329), (37, 333), (34, 342), (34, 346), (32, 351), (32, 355), (30, 360), (30, 364), (27, 373), (27, 377), (21, 402), (108, 402), (113, 383), (113, 379), (118, 361), (118, 357), (120, 352), (120, 348), (122, 343), (122, 339), (125, 330), (125, 326), (127, 321), (127, 317), (129, 312), (130, 303), (135, 283), (152, 282), (156, 289), (215, 402), (306, 402), (306, 401), (291, 373), (279, 356), (265, 340), (270, 340), (288, 349), (297, 355), (309, 367), (308, 363), (303, 353), (295, 342), (280, 327), (265, 317), (246, 309), (260, 309), (278, 314), (293, 321), (310, 334), (306, 325), (300, 316), (285, 301), (268, 292), (244, 285), (223, 283), (246, 279), (269, 270), (284, 260), (295, 249), (303, 238), (309, 226), (313, 214), (314, 204), (315, 203), (315, 181), (311, 165), (307, 158), (307, 156), (301, 147), (290, 134), (274, 123), (263, 118), (242, 112), (229, 111), (228, 110)],
    ];
    const CUTS: &[&[(i16, i16)]] = &[
        &[(156, 174), (219, 174), (223, 175), (231, 179), (234, 183), (238, 190), (239, 202), (236, 212), (229, 220), (224, 223), (217, 225), (146, 225)],
    ];
    const GREEN: Rgb = Rgb::hex(0x04f61a);
    const INK: Rgb = Rgb::hex(0x090c10);
    if !size.is_finite() || size <= 0.0 {
        return;
    }
    let scale = size / 512.0;
    let mut points = Vec::new();
    for (rings, colour) in [(SQUARE, GREEN), (GLYPH, INK), (CUTS, GREEN)] {
        for ring in rings {
            points.clear();
            points.extend(ring.iter().map(|&(x, y)| Point::new(at.x + f32::from(x) * scale, at.y + f32::from(y) * scale)));
            canvas.polygon(&points, colour);
        }
    }
}

const CAP_STYLE: TextStyle = TextStyle::new(Face::SemiBold, 12.0);
const CAP_HEIGHT: f32 = 20.0;
const CAP_MIN: f32 = 22.0;
const CAP_PADDING: f32 = 6.0;
const CAP_RADIUS: f32 = 4.0;
const ARROW_LENGTH: f32 = 10.0;
const ARROW_HEAD: f32 = 2.2;
const ARROW_STROKE: f32 = 1.1;
const CAP_LABEL_MAX: f32 = 120.0;
const HINT_STYLE: TextStyle = TextStyle::new(Face::Regular, 14.0);
const HINT_GAP: f32 = 3.0;
const ACTION_MAX: f32 = 240.0;

fn arrow(key: &str) -> Option<Point> {
    match key {
        "Up" => Some(Point::new(0.0, -1.0)),
        "Down" => Some(Point::new(0.0, 1.0)),
        "Left" => Some(Point::new(-1.0, 0.0)),
        "Right" => Some(Point::new(1.0, 0.0)),
        _ => None,
    }
}

fn cap_width(key: &str) -> f32 {
    if let Some(d) = arrow(key) {
        if d.x == 0.0 { CAP_MIN } else { CAP_STYLE.size + CAP_PADDING * 2.0 }
    } else {
        (text::measure(key, CAP_STYLE).min(CAP_LABEL_MAX) + CAP_PADDING * 2.0).max(CAP_MIN)
    }
}

/// A key cap, its left and middle at `at`; its width.
pub fn key_cap(canvas: &mut Canvas, theme: &Theme, at: Point, key: &str) -> f32 {
    let rect = Rect::new(at.x, at.y - CAP_HEIGHT / 2.0, cap_width(key), CAP_HEIGHT);
    canvas.outline(rect, CAP_RADIUS, BORDER, theme.line_strong);
    if let Some(d) = arrow(key) {
        let c = rect.center();
        let p = |along: f32, across: f32| {
            Point::new(c.x + d.x * along - d.y * across, c.y + d.y * along + d.x * across)
        };
        let half = ARROW_LENGTH / 2.0;
        let tip = p(half, 0.0);
        let wing = |side| p(half - ARROW_HEAD, side);
        canvas.line(&[p(-half, 0.0), tip], ARROW_STROKE, theme.fg);
        canvas.line(&[wing(-ARROW_HEAD), tip, wing(ARROW_HEAD)], ARROW_STROKE, theme.fg);
    } else {
        centered(canvas, rect.inset(CAP_PADDING), key, CAP_STYLE, theme.fg);
    }
    rect.width
}

/// The caps of `hint` and what they do, from `at` (left, middle); the width.
pub fn key_hint(canvas: &mut Canvas, theme: &Theme, at: Point, hint: &KeyHint) -> f32 {
    let mut width = 0.0;
    for key in &hint.keys {
        width += key_cap(canvas, theme, Point::new(at.x + width, at.y), key) + HINT_GAP;
    }
    let action = text::fit(&hint.action, HINT_STYLE, ACTION_MAX);
    let baseline = Point::new(at.x + width, text::baseline(at.y, HINT_STYLE));
    width + canvas.text(baseline, &action, HINT_STYLE, theme.muted)
}

/// The width [`key_hint`] takes.
pub fn key_hint_width(hint: &KeyHint) -> f32 {
    let caps: f32 = hint.keys.iter().map(|key| cap_width(key) + HINT_GAP).sum();
    caps + text::measure(&text::fit(&hint.action, HINT_STYLE, ACTION_MAX), HINT_STYLE)
}

const SLAB_RADIUS: f32 = 5.0;
const SLAB_HIGHLIGHT: f32 = 0.24;

/// A leaning accent slab, the mark of what is chosen.
pub fn accent_slab(canvas: &mut Canvas, theme: &Theme, rect: Rect) {
    canvas.slab(rect, SLAB_RADIUS, theme.accent.mix(WHITE, SLAB_HIGHLIGHT), theme.accent);
}

const STEP_ARROW: f32 = 34.0;
const STEP_STYLE: TextStyle = TextStyle::new(Face::SemiBold, 15.0);
const CHEVRON_SCALE: f32 = 14.0 / 16.0;
const PIP_WIDTH: f32 = 12.0;
const PIP_HEIGHT: f32 = 3.0;
const PIP_GAP: f32 = 3.0;
const PIP_BOTTOM: f32 = 5.0;
const PIP_LIMIT: usize = 7;

/// The parts of a stepper, shared by drawing and hit testing.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StepperParts {
    pub previous: Rect,
    pub value: Rect,
    pub next: Rect,
}

pub fn stepper_parts(rect: Rect) -> StepperParts {
    let width = rect.width.max(0.0);
    let side = STEP_ARROW.min(width / 2.0);
    let value = Rect::new(rect.x + side, rect.y, width - side * 2.0, rect.height);
    StepperParts {
        previous: Rect::new(rect.x, rect.y, side, rect.height),
        value,
        next: Rect::new(value.right(), rect.y, side, rect.height),
    }
}

/// What a stepper shows. `pips` is the chosen index and the count; up to
/// seven choices get a mark each.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Stepper<'a> {
    pub value: &'a str,
    pub pips: (usize, usize),
    pub previous: bool,
    pub next: bool,
    /// The arrow under the pointer: -1, 1 or neither.
    pub hover: i8,
    /// Drawn on the selected row.
    pub selected: bool,
}

pub fn stepper(canvas: &mut Canvas, theme: &Theme, rect: Rect, stepper: &Stepper) {
    let parts = stepper_parts(rect);
    let bg = if stepper.selected { theme.bg } else { theme.surface };
    canvas.rounded(rect, CONTROL_RADIUS, bg);
    for (part, enabled, direction) in [(parts.previous, stepper.previous, -1), (parts.next, stepper.next, 1)] {
        let colour = if !enabled {
            bg.mix(theme.muted, 0.28)
        } else if stepper.hover == direction {
            canvas.rounded(part, CONTROL_RADIUS, theme.hover);
            theme.fg
        } else {
            theme.muted
        };
        let c = part.center();
        let dx = CHEVRON_SCALE * f32::from(direction);
        let dy = CHEVRON_SCALE * 5.0;
        let points = [
            Point::new(c.x - 2.0 * dx, c.y - dy),
            Point::new(c.x + 3.0 * dx, c.y),
            Point::new(c.x - 2.0 * dx, c.y + dy),
        ];
        canvas.clipped(part, |canvas| canvas.line(&points, 2.2 * CHEVRON_SCALE, colour));
    }

    let (index, count) = stepper.pips;
    let pips = (1..=PIP_LIMIT).contains(&count);
    let mut label = parts.value;
    // The two line boxes are 27 and 33 units high in the 34-unit control.
    label.height = (label.height - if pips { 7.0 } else { 1.0 }).max(0.0);
    centered(canvas, label, stepper.value, STEP_STYLE, theme.fg);
    if pips {
        let pitch = PIP_WIDTH + PIP_GAP;
        let start = rect.center().x - (count as f32 * pitch - PIP_GAP) / 2.0;
        let y = rect.bottom() - PIP_BOTTOM - PIP_HEIGHT;
        canvas.clipped(parts.value, |canvas| {
            for i in 0..count {
                let pip = Rect::new(start + i as f32 * pitch, y, PIP_WIDTH, PIP_HEIGHT);
                let colour = if i == index { theme.accent } else { theme.line_strong };
                canvas.rounded(pip, PIP_HEIGHT / 2.0, colour);
            }
        });
    }
}

const SWITCH_INSET: f32 = 3.0;

pub fn switch(canvas: &mut Canvas, theme: &Theme, rect: Rect, on: bool) {
    let end = rect.height.min(rect.width).max(0.0) / 2.0;
    let x = if on { rect.right() - end } else { rect.x + end };
    canvas.rounded(rect, end, if on { theme.accent } else { theme.line_strong });
    let knob = Point::new(x, rect.center().y);
    canvas.circle(knob, (end - SWITCH_INSET).max(0.0), if on { theme.on_accent } else { WHITE });
}

const THUMB_RADIUS: f32 = 9.0;
const TRACK_HEIGHT: f32 = 5.0;

fn unit(fraction: f32) -> f32 {
    fraction.max(0.0).min(1.0)
}

fn slider_travel(rect: Rect) -> (f32, f32) {
    let width = rect.width.max(0.0);
    let radius = THUMB_RADIUS.min(width / 2.0);
    (rect.x + radius, width - radius * 2.0)
}

/// A slider's track in `rect`, its knob at `fraction` (0 to 1).
pub fn slider(canvas: &mut Canvas, theme: &Theme, rect: Rect, fraction: f32) {
    let (start, travel) = slider_travel(rect);
    let middle = rect.center().y;
    let x = start + travel * unit(fraction);
    let height = TRACK_HEIGHT.min(rect.height.max(0.0));
    let track = Rect::new(rect.x, middle - height / 2.0, rect.width, height);
    canvas.rounded(track, height / 2.0, theme.line_strong);
    let filled = Rect { width: x - rect.x, ..track };
    canvas.rounded(filled, height / 2.0, theme.accent);
    canvas.circle(Point::new(x, middle), THUMB_RADIUS.min(rect.width.min(rect.height).max(0.0) / 2.0), theme.fg);
}

/// The fraction a pointer at `x` means on the slider in `rect`.
pub fn slider_fraction(rect: Rect, x: f32) -> f32 {
    let (start, travel) = slider_travel(rect);
    if travel > 0.0 { unit((x - start) / travel) } else { 0.0 }
}

/// How a button looks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ButtonLook {
    Plain,
    /// A key binding: a button with a line around it.
    Key,
    /// Waiting for a key.
    Listening,
}

const BUTTON_STYLE: TextStyle = TextStyle::new(Face::SemiBold, 15.5);
const BUTTON_PADDING: f32 = 14.0;
const KEY_PADDING: f32 = 12.0;
const SLAB_STOP: f32 = 0.6;

fn listening(canvas: &mut Canvas, theme: &Theme, rect: Rect) {
    // The listening key has the same highlight as a tab, without the lean.
    let scale = canvas.scale();
    let top = theme.accent.mix(WHITE, SLAB_HIGHLIGHT);
    let first = (rect.y * scale).floor() as i32;
    let last = (rect.bottom() * scale).ceil() as i32;
    for row in first..last {
        let y = row as f32 / scale;
        let t = (y + 0.5 / scale - rect.y) / (rect.height * SLAB_STOP);
        let strip = Rect::new(rect.x, y, rect.width, 1.0 / scale);
        canvas.clipped(strip, |canvas| canvas.rounded(rect, CONTROL_RADIUS, top.mix(theme.accent, unit(t))));
    }
}

pub fn button(
    canvas: &mut Canvas, theme: &Theme, rect: Rect, label: &str, look: ButtonLook, hover: bool, selected: bool,
) {
    let colour = if look == ButtonLook::Listening {
        listening(canvas, theme, rect);
        theme.on_accent
    } else {
        let bg = if hover { theme.hover } else if selected { theme.bg } else { theme.surface };
        canvas.rounded(rect, CONTROL_RADIUS, bg);
        if look == ButtonLook::Key {
            canvas.outline(rect, CONTROL_RADIUS, BORDER, theme.line_strong);
        }
        theme.fg
    };
    let padding = if look == ButtonLook::Plain { BUTTON_PADDING } else { KEY_PADDING };
    let inner = Rect::new(rect.x + padding, rect.y, (rect.width - padding * 2.0).max(0.0), rect.height);
    centered(canvas, inner, label, BUTTON_STYLE, colour);
}

const METER_RADIUS: f32 = 2.5;

/// A thin bar filled to `fraction`.
pub fn meter(canvas: &mut Canvas, theme: &Theme, rect: Rect, fraction: f32, accent: bool) {
    canvas.rounded(rect, METER_RADIUS, theme.line_strong);
    let filled = Rect { width: rect.width * unit(fraction), ..rect };
    canvas.rounded(filled, METER_RADIUS, if accent { theme.accent } else { theme.fg });
}

const SEGMENT_RADIUS: f32 = 3.0;
const SEGMENT_GAP: f32 = 1.0;
const MARK_WIDTH: f32 = 3.0;
const MARK_EXTRA: f32 = 3.0;
const MARK_GAP: f32 = 2.0;
const MARK_RADIUS: f32 = 2.0;

/// The card's memory: its pools as segments from bright to dim, and a mark
/// at the target.
pub fn vram_bar(canvas: &mut Canvas, theme: &Theme, rect: Rect, vram: &Vram) {
    if !(rect.width >= MARK_WIDTH && rect.height > 0.0) {
        return;
    }
    // The pools and the driver's figure can come from different samples.
    let total: u128 = vram.pools.iter().map(|pool| u128::from(pool.bytes)).sum();
    let scale = total.max(u128::from(vram.budget.max(vram.used))).max(1);
    let position = |bytes: u128| rect.x + rect.width * (bytes.min(scale) as f32 / scale as f32);
    let limit = vram.target.filter(|&n| n > 0).unwrap_or(vram.budget);
    let warning = limit > 0 && vram.used > limit;
    let mark = position(u128::from(limit)).min(rect.right() - MARK_WIDTH);

    // Leave the marker's ring unpainted so it matches the panel under the bar.
    let paint = |canvas: &mut Canvas, left: f32, right: f32, colour| {
        if right <= left {
            return;
        }
        let span = Rect::new(left, rect.y, right - left, rect.height);
        canvas.clipped(span, |canvas| canvas.rounded(rect, SEGMENT_RADIUS, colour));
    };
    let span = |canvas: &mut Canvas, left: f32, right: f32, colour| {
        if limit > 0 {
            paint(canvas, left, right.min(mark - MARK_GAP), colour);
            paint(canvas, left.max(mark + MARK_WIDTH + MARK_GAP), right, colour);
        } else {
            paint(canvas, left, right, colour);
        }
    };

    let mut bytes = 0;
    let mut x = rect.x;
    for (i, pool) in vram.pools.iter().enumerate() {
        bytes += u128::from(pool.bytes);
        let end = position(bytes);
        let colour = if warning { theme.warn } else { segment_colour(theme, i, vram.pools.len()) };
        span(canvas, x, end - SEGMENT_GAP, colour);
        span(canvas, x.max(end - SEGMENT_GAP), end, theme.bg);
        x = end;
    }
    // The driver may report usage even when no pool breakdown is available.
    let used = position(u128::from(vram.used));
    span(canvas, x, used, if warning { theme.warn } else { theme.fg });
    span(canvas, x.max(used), rect.right(), theme.line_strong);
    if limit > 0 {
        let marker = Rect::new(mark, rect.y - MARK_EXTRA, MARK_WIDTH, rect.height + 2.0 * MARK_EXTRA);
        canvas.rounded(marker, MARK_RADIUS, theme.accent);
    }
}

/// The colour of segment `index` of `count`, for a legend beside the bar.
pub fn segment_colour(theme: &Theme, index: usize, count: usize) -> Rgb {
    const SHADES: [f32; 6] = [1.0, 0.78, 0.60, 0.46, 0.35, 0.26];
    let i = index.min(count.saturating_sub(1)).min(SHADES.len() - 1);
    theme.bg.mix(theme.fg, SHADES[i])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Pool, Size};

    #[test]
    fn logo_is_the_rt_mark() {
        let theme = Theme::EMBER;
        let background = Rgb::hex(0x282828);
        let mut canvas = Canvas::new(Size::new(512.0, 512.0), 1.0, background);
        logo(&mut canvas, &theme, Point::new(0.0, 0.0), 512.0);
        let picture = canvas.finish(0.0);
        let at = |x: u32, y: u32| picture.pixels[(y * picture.width + x) as usize];
        // Outside the rounded corner, the square, the R's stem, the hole in
        // the R and the T's bar.
        for (x, y, want) in [
            (1, 1, background),
            (30, 256, Rgb::hex(0x04f61a)),
            (95, 300, Rgb::hex(0x090c10)),
            (190, 195, Rgb::hex(0x04f61a)),
            (470, 108, Rgb::hex(0x090c10)),
        ] {
            assert_eq!(at(x, y), want.0, "({x}, {y})");
        }
    }

    #[test]
    fn stepper_parts_tile_the_control_even_when_narrow() {
        for width in [0.0, 25.0, 68.0, 232.0] {
            let rect = Rect::new(7.5, 20.0, width, 34.0);
            let parts = stepper_parts(rect);
            let regions = [parts.previous, parts.value, parts.next];
            assert_eq!(parts.previous.x, rect.x);
            assert_eq!(parts.previous.right(), parts.value.x);
            assert_eq!(parts.value.right(), parts.next.x);
            assert_eq!(parts.next.right(), rect.right());
            for region in regions {
                assert_eq!((region.y, region.height), (rect.y, rect.height));
                assert!(region.width >= 0.0);
            }
        }
    }

    #[test]
    fn slider_tracks_the_thumb_and_clamps_during_drag() {
        let rect = Rect::new(10.5, 10.0, 164.0, 24.0);
        let (start, travel) = slider_travel(rect);
        for fraction in [0.0, 0.25, 0.5, 0.73, 1.0] {
            let x = start + travel * fraction;
            assert!((slider_fraction(rect, x) - fraction).abs() < 1e-6);
        }
        assert_eq!(slider_fraction(rect, -100.0), 0.0);
        assert_eq!(slider_fraction(rect, 500.0), 1.0);
        assert_eq!(slider_fraction(rect, f32::NAN), 0.0);
        assert_eq!(slider_fraction(Rect::default(), 10.0), 0.0);
    }

    #[test]
    fn vram_fits_all_pools_even_when_the_sum_exceeds_the_counter_range() {
        let theme = Theme::EMBER;
        let mut canvas = Canvas::new(Size::new(120.0, 20.0), 1.0, theme.panel);
        let bar = Rect::new(10.0, 6.0, 100.0, 8.0);
        let pool = Pool { name: String::new(), bytes: u64::MAX };
        let vram = Vram { budget: u64::MAX, pools: vec![pool; 2], ..Vram::default() };
        vram_bar(&mut canvas, &theme, bar, &vram);
        let picture = canvas.finish(0.0);
        for row in picture.pixels.chunks_exact(120) {
            assert!(row[..10].iter().chain(&row[110..]).all(|&pixel| pixel == theme.panel.0));
        }
        let middle = &picture.pixels[10 * 120..];
        assert_eq!(middle[20], theme.fg.0);
        assert_eq!(middle[58], theme.panel.0);
        assert_eq!(middle[60], theme.accent.0);
        assert_eq!(middle[90], segment_colour(&theme, 1, 2).0);
    }

    #[test]
    fn over_target_usage_without_pools_keeps_the_marker_and_gap() {
        let theme = Theme::EMBER;
        let mut canvas = Canvas::new(Size::new(100.0, 16.0), 1.0, theme.bg);
        let vram = Vram { budget: 100, target: Some(50), used: 80, pools: vec![] };
        vram_bar(&mut canvas, &theme, Rect::new(0.0, 4.0, 100.0, 8.0), &vram);
        let picture = canvas.finish(0.0);
        let row = &picture.pixels[8 * 100..];
        assert_eq!(row[30], theme.warn.0);
        assert_eq!(row[49], theme.bg.0);
        assert_eq!(row[51], theme.accent.0);
        assert_eq!(row[54], theme.bg.0);
        assert_eq!(row[79], theme.warn.0);
        assert_eq!(row[80], theme.line_strong.0);
    }
}
