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
