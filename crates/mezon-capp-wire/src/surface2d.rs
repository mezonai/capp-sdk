use std::collections::HashMap;
use serde::Serialize;

use crate::codec::WireError;
use crate::constants::*;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "op")]
pub enum Surface2dCommand {
    Clear {
        color_rgba: u32,
    },
    Save,
    Restore,
    Transform {
        a: f32,
        b: f32,
        c: f32,
        d: f32,
        tx: f32,
        ty: f32,
    },
    ClipRect {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
    },
    FillRect {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radius: f32,
        color_rgba: u32,
    },
    StrokePath {
        stroke_width: f32,
        cap_join: u8,
        color_rgba: u32,
        verbs: Vec<u8>,
        points: Vec<f32>,
    },
    DrawText {
        x: f32,
        y: f32,
        size_dp: f32,
        color_rgba: u32,
        text: String,
    },
    BlitAsset {
        asset_id: u16,
        sx: f32,
        sy: f32,
        sw: f32,
        sh: f32,
        dx: f32,
        dy: f32,
        dw: f32,
        dh: f32,
        alpha: f32,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Surface2dFrame {
    pub node_id: u32,
    pub frame_seq: u32,
    pub commands: Vec<Surface2dCommand>,
}

fn check_finite(vals: &[f32], ctx: &str) -> Result<(), WireError> {
    for &v in vals {
        if !v.is_finite() {
            return Err(WireError::Decode(format!("Non-finite float in surface2d {ctx}")));
        }
    }
    Ok(())
}

pub fn validate_surface2d_commands(commands: &[Surface2dCommand]) -> Result<(), WireError> {
    if commands.len() > MAX_SURFACE2D_COMMANDS {
        return Err(WireError::Decode(format!(
            "surface2d command count {} exceeds {MAX_SURFACE2D_COMMANDS}",
            commands.len()
        )));
    }
    let mut stack_depth = 0usize;
    for cmd in commands {
        match cmd {
            Surface2dCommand::Clear { .. } => {}
            Surface2dCommand::Save => {
                stack_depth += 1;
                if stack_depth > MAX_SURFACE2D_STACK_DEPTH {
                    return Err(WireError::Decode(format!(
                        "surface2d stack depth exceeds {MAX_SURFACE2D_STACK_DEPTH}"
                    )));
                }
            }
            Surface2dCommand::Restore => {
                if stack_depth == 0 {
                    return Err(WireError::Decode("surface2d RESTORE underflow".into()));
                }
                stack_depth -= 1;
            }
            Surface2dCommand::Transform { a, b, c, d, tx, ty } => {
                check_finite(&[*a, *b, *c, *d, *tx, *ty], "Transform")?;
            }
            Surface2dCommand::ClipRect { x, y, w, h } => {
                check_finite(&[*x, *y, *w, *h], "ClipRect")?;
                if *w < 0.0 || *h < 0.0 {
                    return Err(WireError::Decode("surface2d ClipRect negative dimension".into()));
                }
            }
            Surface2dCommand::FillRect { x, y, w, h, radius, .. } => {
                check_finite(&[*x, *y, *w, *h, *radius], "FillRect")?;
                if *w < 0.0 || *h < 0.0 || *radius < 0.0 {
                    return Err(WireError::Decode("surface2d FillRect negative dimension".into()));
                }
            }
            Surface2dCommand::StrokePath { stroke_width, points, .. } => {
                check_finite(&[*stroke_width], "StrokePath")?;
                check_finite(points, "StrokePath points")?;
                if *stroke_width < 0.0 || points.len() % 2 != 0 {
                    return Err(WireError::Decode("Invalid surface2d StrokePath geometry".into()));
                }
            }
            Surface2dCommand::DrawText { x, y, size_dp, .. } => {
                check_finite(&[*x, *y, *size_dp], "DrawText")?;
                if *size_dp <= 0.0 {
                    return Err(WireError::Decode("surface2d DrawText size_dp must be > 0".into()));
                }
            }
            Surface2dCommand::BlitAsset {
                sx,
                sy,
                sw,
                sh,
                dx,
                dy,
                dw,
                dh,
                alpha,
                ..
            } => {
                check_finite(&[*sx, *sy, *sw, *sh, *dx, *dy, *dw, *dh, *alpha], "BlitAsset")?;
                if *sw < 0.0 || *sh < 0.0 || *dw < 0.0 || *dh < 0.0 {
                    return Err(WireError::Decode("surface2d BlitAsset negative rect".into()));
                }
            }
        }
    }
    Ok(())
}

pub fn encode_surface2d_frame(frame: &Surface2dFrame) -> Result<Vec<u8>, WireError> {
    validate_surface2d_commands(&frame.commands)?;
    let mut strings = Vec::<String>::new();
    let mut str_map = HashMap::<String, u32>::new();
    let mut out = Vec::with_capacity(256);

    out.extend_from_slice(&SURFACE2D_MAGIC.to_le_bytes());
    out.extend_from_slice(&PROTOCOL_VERSION.to_le_bytes());
    let flags_pos = out.len();
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&frame.node_id.to_le_bytes());
    out.extend_from_slice(&frame.frame_seq.to_le_bytes());
    out.extend_from_slice(&(frame.commands.len() as u32).to_le_bytes());
    let str_off_pos = out.len();
    out.extend_from_slice(&0u32.to_le_bytes());

    for cmd in &frame.commands {
        match cmd {
            Surface2dCommand::Clear { color_rgba } => {
                out.push(surface2d_op::CLEAR);
                out.extend_from_slice(&color_rgba.to_le_bytes());
            }
            Surface2dCommand::Save => out.push(surface2d_op::SAVE),
            Surface2dCommand::Restore => out.push(surface2d_op::RESTORE),
            Surface2dCommand::Transform { a, b, c, d, tx, ty } => {
                out.push(surface2d_op::TRANSFORM);
                for f in [*a, *b, *c, *d, *tx, *ty] {
                    out.extend_from_slice(&f.to_le_bytes());
                }
            }
            Surface2dCommand::ClipRect { x, y, w, h } => {
                out.push(surface2d_op::CLIP_RECT);
                for f in [*x, *y, *w, *h] {
                    out.extend_from_slice(&f.to_le_bytes());
                }
            }
            Surface2dCommand::FillRect {
                x,
                y,
                w,
                h,
                radius,
                color_rgba,
            } => {
                out.push(surface2d_op::FILL_RECT);
                for f in [*x, *y, *w, *h, *radius] {
                    out.extend_from_slice(&f.to_le_bytes());
                }
                out.extend_from_slice(&color_rgba.to_le_bytes());
            }
            Surface2dCommand::StrokePath {
                stroke_width,
                cap_join,
                color_rgba,
                verbs,
                points,
            } => {
                out.push(surface2d_op::STROKE_PATH);
                out.extend_from_slice(&stroke_width.to_le_bytes());
                out.push(*cap_join);
                out.extend_from_slice(&color_rgba.to_le_bytes());
                out.extend_from_slice(&(verbs.len() as u16).to_le_bytes());
                out.extend_from_slice(verbs);
                out.extend_from_slice(&(points.len() as u16).to_le_bytes());
                for p in points {
                    out.extend_from_slice(&p.to_le_bytes());
                }
            }
            Surface2dCommand::DrawText {
                x,
                y,
                size_dp,
                color_rgba,
                text,
            } => {
                let idx = if let Some(&i) = str_map.get(text) {
                    i
                } else {
                    let i = strings.len() as u32;
                    strings.push(text.clone());
                    str_map.insert(text.clone(), i);
                    i
                };
                out.push(surface2d_op::DRAW_TEXT);
                out.extend_from_slice(&x.to_le_bytes());
                out.extend_from_slice(&y.to_le_bytes());
                out.extend_from_slice(&size_dp.to_le_bytes());
                out.extend_from_slice(&color_rgba.to_le_bytes());
                out.extend_from_slice(&idx.to_le_bytes());
            }
            Surface2dCommand::BlitAsset {
                asset_id,
                sx,
                sy,
                sw,
                sh,
                dx,
                dy,
                dw,
                dh,
                alpha,
            } => {
                out.push(surface2d_op::BLIT_ASSET);
                out.extend_from_slice(&asset_id.to_le_bytes());
                for f in [*sx, *sy, *sw, *sh, *dx, *dy, *dw, *dh, *alpha] {
                    out.extend_from_slice(&f.to_le_bytes());
                }
            }
        }
    }

    let str_off = out.len() as u32;
    out[str_off_pos..str_off_pos + 4].copy_from_slice(&str_off.to_le_bytes());
    if !strings.is_empty() {
        out[flags_pos..flags_pos + 2].copy_from_slice(&FLAG_HAS_STRING_TABLE.to_le_bytes());
        out.extend_from_slice(&(strings.len() as u32).to_le_bytes());
        for s in &strings {
            let b = s.as_bytes();
            out.extend_from_slice(&(b.len() as u32).to_le_bytes());
            out.extend_from_slice(b);
        }
    }
    if out.len() > MAX_SURFACE2D_BYTES {
        return Err(WireError::Decode("surface2d frame exceeds byte limit".into()));
    }
    Ok(out)
}

pub fn decode_surface2d_frame(bytes: &[u8]) -> Result<Surface2dFrame, WireError> {
    if bytes.len() < SURFACE2D_HEADER_SIZE || bytes.len() > MAX_SURFACE2D_BYTES {
        return Err(WireError::Decode("Invalid surface2d frame size".into()));
    }
    let mut pos = 0usize;
    let slice = |p: &mut usize, n: usize| -> Result<&[u8], WireError> {
        if p.checked_add(n).map_or(true, |end| end > bytes.len()) {
            return Err(WireError::Decode("Unexpected EOF in surface2d".into()));
        }
        let s = &bytes[*p..*p + n];
        *p += n;
        Ok(s)
    };
    let u8_ = |p: &mut usize| -> Result<u8, WireError> { Ok(slice(p, 1)?[0]) };
    let u16_ = |p: &mut usize| -> Result<u16, WireError> {
        let s = slice(p, 2)?;
        Ok(u16::from_le_bytes([s[0], s[1]]))
    };
    let u32_ = |p: &mut usize| -> Result<u32, WireError> {
        let s = slice(p, 4)?;
        Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    };
    let f32_ = |p: &mut usize| -> Result<f32, WireError> {
        let s = slice(p, 4)?;
        Ok(f32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    };

    if u32_(&mut pos)? != SURFACE2D_MAGIC || u16_(&mut pos)? != PROTOCOL_VERSION {
        return Err(WireError::Decode("Invalid surface2d header".into()));
    }
    let flags = u16_(&mut pos)?;
    let node_id = u32_(&mut pos)?;
    let frame_seq = u32_(&mut pos)?;
    let cmd_count = u32_(&mut pos)? as usize;
    let str_offset = u32_(&mut pos)? as usize;

    if cmd_count > MAX_SURFACE2D_COMMANDS
        || str_offset < SURFACE2D_HEADER_SIZE
        || str_offset > bytes.len()
    {
        return Err(WireError::Decode("Invalid surface2d header offsets/count".into()));
    }

    let mut strings = Vec::new();
    if (flags & FLAG_HAS_STRING_TABLE) != 0 {
        let mut s_pos = str_offset;
        let scount = u32_(&mut s_pos)? as usize;
        for _ in 0..scount {
            let slen = u32_(&mut s_pos)? as usize;
            let sbytes = slice(&mut s_pos, slen)?;
            strings.push(
                std::str::from_utf8(sbytes)
                    .map(str::to_owned)
                    .map_err(|_| WireError::Decode("Invalid UTF-8 in surface2d".into()))?,
            );
        }
        if s_pos != bytes.len() {
            return Err(WireError::Decode("Trailing bytes in surface2d string table".into()));
        }
    } else if str_offset != bytes.len() {
        return Err(WireError::Decode("Unexpected bytes without surface2d string table".into()));
    }

    let mut commands = Vec::with_capacity(cmd_count);
    for _ in 0..cmd_count {
        if pos >= str_offset {
            return Err(WireError::Decode("Truncated surface2d commands".into()));
        }
        let op = u8_(&mut pos)?;
        let cmd = match op {
            surface2d_op::CLEAR => Surface2dCommand::Clear {
                color_rgba: u32_(&mut pos)?,
            },
            surface2d_op::SAVE => Surface2dCommand::Save,
            surface2d_op::RESTORE => Surface2dCommand::Restore,
            surface2d_op::TRANSFORM => Surface2dCommand::Transform {
                a: f32_(&mut pos)?,
                b: f32_(&mut pos)?,
                c: f32_(&mut pos)?,
                d: f32_(&mut pos)?,
                tx: f32_(&mut pos)?,
                ty: f32_(&mut pos)?,
            },
            surface2d_op::CLIP_RECT => Surface2dCommand::ClipRect {
                x: f32_(&mut pos)?,
                y: f32_(&mut pos)?,
                w: f32_(&mut pos)?,
                h: f32_(&mut pos)?,
            },
            surface2d_op::FILL_RECT => Surface2dCommand::FillRect {
                x: f32_(&mut pos)?,
                y: f32_(&mut pos)?,
                w: f32_(&mut pos)?,
                h: f32_(&mut pos)?,
                radius: f32_(&mut pos)?,
                color_rgba: u32_(&mut pos)?,
            },
            surface2d_op::STROKE_PATH => {
                let stroke_width = f32_(&mut pos)?;
                let cap_join = u8_(&mut pos)?;
                let color_rgba = u32_(&mut pos)?;
                let vcount = u16_(&mut pos)? as usize;
                let verbs = slice(&mut pos, vcount)?.to_vec();
                let pcount = u16_(&mut pos)? as usize;
                let mut points = Vec::with_capacity(pcount);
                for _ in 0..pcount {
                    points.push(f32_(&mut pos)?);
                }
                Surface2dCommand::StrokePath {
                    stroke_width,
                    cap_join,
                    color_rgba,
                    verbs,
                    points,
                }
            }
            surface2d_op::DRAW_TEXT => {
                let x = f32_(&mut pos)?;
                let y = f32_(&mut pos)?;
                let size_dp = f32_(&mut pos)?;
                let color_rgba = u32_(&mut pos)?;
                let sref = u32_(&mut pos)? as usize;
                let text = strings
                    .get(sref)
                    .ok_or_else(|| WireError::Decode("surface2d string ref OOB".into()))?
                    .clone();
                Surface2dCommand::DrawText {
                    x,
                    y,
                    size_dp,
                    color_rgba,
                    text,
                }
            }
            surface2d_op::BLIT_ASSET => Surface2dCommand::BlitAsset {
                asset_id: u16_(&mut pos)?,
                sx: f32_(&mut pos)?,
                sy: f32_(&mut pos)?,
                sw: f32_(&mut pos)?,
                sh: f32_(&mut pos)?,
                dx: f32_(&mut pos)?,
                dy: f32_(&mut pos)?,
                dw: f32_(&mut pos)?,
                dh: f32_(&mut pos)?,
                alpha: f32_(&mut pos)?,
            },
            _ => return Err(WireError::Decode(format!("Unknown surface2d op {op}"))),
        };
        commands.push(cmd);
    }

    if pos != str_offset {
        return Err(WireError::Decode("Unconsumed bytes in surface2d command buffer".into()));
    }
    validate_surface2d_commands(&commands)?;
    Ok(Surface2dFrame {
        node_id,
        frame_seq,
        commands,
    })
}
