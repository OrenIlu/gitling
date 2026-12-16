//! Renders the tray icon (a git-branch glyph with a coloured status dot) at runtime.

pub const SIZE: u32 = 32;

/// Returns true when the Windows taskbar uses the light theme.
pub fn taskbar_is_light() -> bool {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
        .and_then(|k| k.get_value::<u32, _>("SystemUsesLightTheme"))
        .map(|v| v == 1)
        .unwrap_or(false)
}

fn seg_dist(px: f32, py: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let (dx, dy) = (bx - ax, by - ay);
    let t = (((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
    (px - (ax + t * dx)).hypot(py - (ay + t * dy))
}

/// state: "clean" | "changes" | "sync" | "error"
pub fn render(state: &str, light_taskbar: bool) -> Vec<u8> {
    let s = SIZE as usize;
    let k = SIZE as f32 / 24.0; // glyph is designed on a 24-unit grid
    let fg: (f32, f32, f32) = if light_taskbar { (28.0, 28.0, 34.0) } else { (255.0, 255.0, 255.0) };
    let fg_alpha = if state == "clean" { 0.78 } else { 1.0 };
    let dot: Option<(f32, f32, f32)> = match state {
        "changes" => Some((78.0, 161.0, 255.0)),
        "sync" => Some((245.0, 158.0, 66.0)),
        "error" => Some((240.0, 84.0, 84.0)),
        _ => None,
    };
    let half = 1.2; // half stroke width in grid units
    let mut buf = vec![0u8; s * s * 4];
    for py in 0..s {
        for px in 0..s {
            let x = (px as f32 + 0.5) / k;
            let y = (py as f32 + 0.5) / k;
            let mut d = seg_dist(x, y, 6.0, 3.0, 6.0, 15.0);
            d = d.min(((x - 18.0).hypot(y - 6.0) - 3.0).abs());
            d = d.min(((x - 6.0).hypot(y - 18.0) - 3.0).abs());
            // quarter arc centred at (9,9), r=9, from (18,9) to (9,18)
            let arc = if x >= 9.0 && y >= 9.0 {
                ((x - 9.0).hypot(y - 9.0) - 9.0).abs()
            } else {
                (x - 18.0).hypot(y - 9.0).min((x - 9.0).hypot(y - 18.0))
            };
            d = d.min(arc);
            let mut ga = ((half - d) * k + 0.5).clamp(0.0, 1.0) * fg_alpha;
            let mut da = 0.0;
            if dot.is_some() {
                let dd = (x - 19.0).hypot(y - 19.0);
                ga *= ((dd - 5.6) * k + 0.5).clamp(0.0, 1.0); // knock out around the dot
                da = ((4.2 - dd) * k + 0.5).clamp(0.0, 1.0);
            }
            let (dr, dg, db) = dot.unwrap_or((0.0, 0.0, 0.0));
            // composite dot over glyph (premultiplied then un-premultiply)
            let a = da + ga * (1.0 - da);
            let i = (py * s + px) * 4;
            if a > 0.0 {
                let r = (dr * da + fg.0 * ga * (1.0 - da)) / a;
                let g = (dg * da + fg.1 * ga * (1.0 - da)) / a;
                let b = (db * da + fg.2 * ga * (1.0 - da)) / a;
                buf[i] = r.round() as u8;
                buf[i + 1] = g.round() as u8;
                buf[i + 2] = b.round() as u8;
                buf[i + 3] = (a * 255.0).round() as u8;
            }
        }
    }
    buf
}

/// The cozy-mode tray icon: a 16 × 16 pixel-art sprout in a pot, drawn at 2×,
/// with the same status colours as a square pixel dot in the corner.
const POT: [&str; 12] = [
    "...lgg..ggl.....",
    "....gGttGg......",
    "......tt........",
    "......tt........",
    "..oooooooooo....",
    "..orrrrrrrPo....",
    "..oooooooooo....",
    "...opppppPo.....",
    "...opppppPo.....",
    "....oooooo......",
    "................",
    "................",
];

fn pot_colour(c: char) -> Option<[u8; 3]> {
    Some(match c {
        'l' => [0xa6, 0xe0, 0x7a],
        'g' => [0x6d, 0xbb, 0x4f],
        'G' => [0x3f, 0x8a, 0x3a],
        't' => [0x4f, 0x8f, 0x3a],
        'o' => [0x3b, 0x2a, 0x20],
        'r' => [0xe0, 0x8a, 0x5a],
        'p' => [0xc8, 0x69, 0x3e],
        'P' => [0x9c, 0x4a, 0x2a],
        _ => return None,
    })
}

/// state: "clean" | "changes" | "sync" | "error"
pub fn render_pot(state: &str) -> Vec<u8> {
    let s = SIZE as usize;
    let mut buf = vec![0u8; s * s * 4];
    let put = |buf: &mut Vec<u8>, x: usize, y: usize, rgba: [u8; 4]| {
        if x < s && y < s {
            let i = (y * s + x) * 4;
            buf[i..i + 4].copy_from_slice(&rgba);
        }
    };
    // 16 art pixels → 32 px; shift down 3 art rows so the pot sits centred.
    for (ry, row) in POT.iter().enumerate() {
        for (rx, ch) in row.chars().enumerate() {
            if let Some(rgb) = pot_colour(ch) {
                for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                    put(&mut buf, rx * 2 + dx, (ry + 3) * 2 + dy, [rgb[0], rgb[1], rgb[2], 255]);
                }
            }
        }
    }
    let dot = match state {
        "changes" => Some([78, 161, 255]),
        "sync" => Some([245, 158, 66]),
        "error" => Some([240, 84, 84]),
        _ => None,
    };
    if let Some(rgb) = dot {
        // 10 × 10 square with a transparent 2 px gap around it.
        for y in 20..32 {
            for x in 20..32 {
                put(&mut buf, x, y, [0, 0, 0, 0]);
            }
        }
        for y in 22..32 {
            for x in 22..32 {
                put(&mut buf, x, y, [rgb[0], rgb[1], rgb[2], 255]);
            }
        }
    }
    buf
}

#[cfg(test)]
mod tests {
    #[test]
    fn icons_are_full_and_visible() {
        for s in ["clean", "changes", "sync", "error"] {
            for img in [super::render(s, false), super::render(s, true), super::render_pot(s)] {
                assert_eq!(img.len(), (super::SIZE * super::SIZE * 4) as usize);
                assert!(img.chunks(4).filter(|p| p[3] > 0).count() > 40, "{s} too empty");
            }
        }
    }
}
