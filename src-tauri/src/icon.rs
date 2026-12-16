//! Renders the tray icon (the pixel-art sprout pot with a coloured status dot) at runtime.

pub const SIZE: u32 = 32;

/// The tray icon: a 16 × 16 pixel-art sprout in a pot, drawn at 2×,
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
            for img in [super::render_pot(s)] {
                assert_eq!(img.len(), (super::SIZE * super::SIZE * 4) as usize);
                assert!(img.chunks(4).filter(|p| p[3] > 0).count() > 40, "{s} too empty");
            }
        }
    }
}
