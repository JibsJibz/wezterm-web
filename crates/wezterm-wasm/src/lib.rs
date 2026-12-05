//! WebAssembly FFI bridge for WezTerm's virtual terminal emulator (`wezterm-term`).
//!
//! Designed as a zero-import standalone WASM module (no wasm-bindgen, no WASI)
//! with a packed RenderState snapshot API for 60fps Canvas rendering.

use std::alloc::{alloc, dealloc, Layout};
use std::io::Write;
use std::slice;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use wezterm_cell::color::{ColorAttribute, RgbColor, SrgbaTuple};
use wezterm_cell::{Blink, Intensity, Underline};
use wezterm_escape_parser::csi::KittyKeyboardFlags;
use wezterm_surface::{CursorShape, CursorVisibility, SequenceNo};
use wezterm_term::color::ColorPalette;
use wezterm_term::{
    Alert, AlertHandler, Clipboard, ClipboardSelection, KeyCode, KeyModifiers, MouseButton,
    MouseEncoding, MouseEvent, MouseEventKind, StableRowIndex, Terminal, TerminalConfiguration,
    TerminalSize,
};

// ============================================================================
// Cell attribute & mode bitflag constants (shared with TypeScript)
// ============================================================================

pub const CELL_FLAG_BOLD: u16 = 1 << 0;
pub const CELL_FLAG_DIM: u16 = 1 << 1;
pub const CELL_FLAG_ITALIC: u16 = 1 << 2;
pub const CELL_FLAG_INVERSE: u16 = 1 << 3;
pub const CELL_FLAG_INVISIBLE: u16 = 1 << 4;
pub const CELL_FLAG_STRIKETHROUGH: u16 = 1 << 5;
pub const CELL_FLAG_OVERLINE: u16 = 1 << 6;
pub const CELL_FLAG_BLINK: u16 = 1 << 7;
pub const CELL_FLAG_GRAPHEME: u16 = 1 << 8;
pub const CELL_FLAG_HYPERLINK: u16 = 1 << 9;
pub const CELL_FLAG_CUSTOM_UNDERLINE_COLOR: u16 = 1 << 10;
pub const CELL_FLAG_DEFAULT_BG: u16 = 1 << 11;

pub const MODE_APP_CURSOR: u32 = 1 << 0;
pub const MODE_APP_KEYPAD: u32 = 1 << 1;
pub const MODE_BRACKETED_PASTE: u32 = 1 << 2;
pub const MODE_MOUSE_TRACKING: u32 = 1 << 3;
pub const MODE_MOUSE_BUTTON_EVENT: u32 = 1 << 4;
pub const MODE_MOUSE_ANY_EVENT: u32 = 1 << 5;
pub const MODE_MOUSE_SGR: u32 = 1 << 6;
pub const MODE_MOUSE_SGR_PIXELS: u32 = 1 << 7;
pub const MODE_FOCUS_TRACKING: u32 = 1 << 8;
pub const MODE_ALT_SCREEN: u32 = 1 << 9;
pub const MODE_CURSOR_VISIBLE: u32 = 1 << 10;
pub const MODE_INSERT_MODE: u32 = 1 << 11;
pub const MODE_ORIGIN_MODE: u32 = 1 << 12;
pub const MODE_AUTO_WRAP: u32 = 1 << 13;
pub const MODE_KITTY_KEYBOARD: u32 = 1 << 14;
pub const MODE_REVERSE_VIDEO: u32 = 1 << 15;

pub const RENDER_CLEAN: u32 = 0;
pub const RENDER_DIRTY_PARTIAL: u32 = 1;
pub const RENDER_DIRTY_FULL: u32 = 2;

pub const MAX_COLS: usize = 1000;
pub const MAX_ROWS: usize = 500;
pub const MAX_SCROLLBACK: usize = 100_000;
pub const MAX_OUTPUT_BUFFER_BYTES: usize = 64 * 1024;
pub const MAX_CLIPBOARD_BYTES: usize = 64 * 1024;
pub const MAX_GRAPHEME_POOL_BYTES: usize = 4 * 1024 * 1024;

/// Packed 20-byte cell representation in linear WASM memory.
///
/// Layout (little-endian, 4-byte aligned):
/// - offset  0..4 : `codepoint` (u32) — Unicode scalar value, or byte offset into `grapheme_pool` if `CELL_FLAG_GRAPHEME`
/// - offset  4..7 : `fg_r`, `fg_g`, `fg_b` (u8 x 3)
/// - offset  7    : `width` (u8) — 0 = wide-char continuation, 1 = normal, 2 = wide
/// - offset  8..11: `bg_r`, `bg_g`, `bg_b` (u8 x 3)
/// - offset 11    : `underline_style` (u8) — 0=none, 1=single, 2=double, 3=curly, 4=dotted, 5=dashed
/// - offset 12..14: `flags` (u16)
/// - offset 14..16: `grapheme_len` (u16) — byte length in `grapheme_pool` when `CELL_FLAG_GRAPHEME` is set
/// - offset 16..19: `ul_r`, `ul_g`, `ul_b` (u8 x 3)
/// - offset 19    : `_pad` (u8)
#[repr(C)]
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct RenderCell {
    pub codepoint: u32,
    pub fg_r: u8,
    pub fg_g: u8,
    pub fg_b: u8,
    pub width: u8,
    pub bg_r: u8,
    pub bg_g: u8,
    pub bg_b: u8,
    pub underline_style: u8,
    pub flags: u16,
    pub grapheme_len: u16,
    pub ul_r: u8,
    pub ul_g: u8,
    pub ul_b: u8,
    pub _pad: u8,
}

const _: () = assert!(std::mem::size_of::<RenderCell>() == 20);

// ============================================================================
// WezTerm configuration, writer, clipboard & alert bridge
// ============================================================================

#[derive(Debug)]
struct WebTermConfig {
    scrollback: usize,
    palette: Mutex<ColorPalette>,
    generation: AtomicUsize,
}

impl WebTermConfig {
    fn new(scrollback: usize) -> Self {
        Self {
            scrollback,
            palette: Mutex::new(ColorPalette::default()),
            generation: AtomicUsize::new(1),
        }
    }

    fn update_palette<F: FnOnce(&mut ColorPalette)>(&self, f: F) {
        if let Ok(mut pal) = self.palette.lock() {
            f(&mut pal);
        }
        self.generation.fetch_add(1, Ordering::Relaxed);
    }
}

impl TerminalConfiguration for WebTermConfig {
    fn generation(&self) -> usize {
        self.generation.load(Ordering::Relaxed)
    }

    fn scrollback_size(&self) -> usize {
        self.scrollback
    }

    fn color_palette(&self) -> ColorPalette {
        self.palette
            .lock()
            .map(|p| p.clone())
            .unwrap_or_else(|_| ColorPalette::default())
    }

    fn enable_kitty_keyboard(&self) -> bool {
        true
    }

    fn enable_kitty_graphics(&self) -> bool {
        false
    }

    fn enable_title_reporting(&self) -> bool {
        false
    }

    fn enable_checksum_rectangular_area(&self) -> bool {
        false
    }
}

struct SharedWriter {
    buf: Arc<Mutex<Vec<u8>>>,
}

impl Write for SharedWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        if let Ok(mut guard) = self.buf.lock() {
            let remaining = MAX_OUTPUT_BUFFER_BYTES.saturating_sub(guard.len());
            if remaining > 0 {
                let to_copy = data.len().min(remaining);
                guard.extend_from_slice(&data[..to_copy]);
            }
        }
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[derive(Default)]
struct SharedAlerts {
    bell_count: u32,
    title_changed: bool,
    palette_changed: bool,
    clipboard_data: Option<String>,
    clipboard_changed: bool,
}

struct WebAlertHandler {
    state: Arc<Mutex<SharedAlerts>>,
}

impl AlertHandler for WebAlertHandler {
    fn alert(&mut self, alert: Alert) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        match alert {
            Alert::Bell => {
                state.bell_count = state.bell_count.saturating_add(1);
            }
            Alert::WindowTitleChanged(_)
            | Alert::TabTitleChanged(_)
            | Alert::IconTitleChanged(_) => {
                state.title_changed = true;
            }
            Alert::PaletteChanged => {
                state.palette_changed = true;
            }
            _ => {}
        }
    }
}

struct WebClipboard {
    state: Arc<Mutex<SharedAlerts>>,
}

impl Clipboard for WebClipboard {
    fn set_contents(
        &self,
        _selection: ClipboardSelection,
        data: Option<String>,
    ) -> anyhow::Result<()> {
        if let Some(ref text) = data {
            if text.len() > MAX_CLIPBOARD_BYTES {
                return Ok(());
            }
        }
        if let Ok(mut state) = self.state.lock() {
            state.clipboard_data = data;
            state.clipboard_changed = true;
        }
        Ok(())
    }
}

// ============================================================================
// Terminal Instance + RenderState snapshot buffer
// ============================================================================

pub struct WezTermInstance {
    terminal: Terminal,
    config: Arc<WebTermConfig>,
    output_buf: Arc<Mutex<Vec<u8>>>,
    output_snapshot: Vec<u8>,
    alerts: Arc<Mutex<SharedAlerts>>,
    clipboard_snapshot: Vec<u8>,

    // RenderState snapshot
    render_cells: Vec<RenderCell>,
    dirty_rows: Vec<u8>,
    grapheme_pool: Vec<u8>,
    last_render_seqno: SequenceNo,
    last_viewport_offset: u32,
    last_view_top_stable: Option<StableRowIndex>,
    last_alt_screen: bool,
    last_reverse_video: bool,
    last_cols: usize,
    last_rows: usize,
    force_full_render: bool,
    cursor_x: u16,
    cursor_y: i32,
    cursor_visible: bool,
    cursor_shape: u8,
}

#[inline]
fn srgba_to_rgb8(color: SrgbaTuple) -> (u8, u8, u8) {
    let (r, g, b, _) = color.to_tuple_rgba();
    (
        (r.clamp(0.0, 1.0) * 255.0).round() as u8,
        (g.clamp(0.0, 1.0) * 255.0).round() as u8,
        (b.clamp(0.0, 1.0) * 255.0).round() as u8,
    )
}

#[inline]
fn rgb8_to_srgba(r: u8, g: u8, b: u8) -> SrgbaTuple {
    RgbColor::new_8bpc(r, g, b).into()
}

fn encode_cursor_shape(shape: CursorShape) -> u8 {
    match shape {
        CursorShape::Default | CursorShape::SteadyBlock => 0,
        CursorShape::BlinkingBlock => 1,
        CursorShape::SteadyUnderline => 2,
        CursorShape::BlinkingUnderline => 3,
        CursorShape::SteadyBar => 4,
        CursorShape::BlinkingBar => 5,
    }
}

impl WezTermInstance {
    pub fn new(cols: u16, rows: u16, scrollback: u32) -> Self {
        let cols = (cols as usize).clamp(1, MAX_COLS);
        let rows = (rows as usize).clamp(1, MAX_ROWS);
        let scrollback = (scrollback as usize).min(MAX_SCROLLBACK);
        let config = Arc::new(WebTermConfig::new(scrollback));
        let output_buf = Arc::new(Mutex::new(Vec::with_capacity(256)));
        let alerts = Arc::new(Mutex::new(SharedAlerts::default()));

        let size = TerminalSize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
            dpi: 96,
        };

        let writer = Box::new(SharedWriter {
            buf: Arc::clone(&output_buf),
        });

        let mut terminal = Terminal::new(
            size,
            config.clone(),
            "WezTerm-Web",
            env!("CARGO_PKG_VERSION"),
            writer,
        );
        terminal.set_notification_handler(Box::new(WebAlertHandler {
            state: Arc::clone(&alerts),
        }));
        let clipboard: Arc<dyn Clipboard> = Arc::new(WebClipboard {
            state: Arc::clone(&alerts),
        });
        terminal.set_clipboard(&clipboard);

        Self {
            terminal,
            config,
            output_buf,
            output_snapshot: Vec::new(),
            alerts,
            clipboard_snapshot: Vec::new(),
            render_cells: vec![RenderCell::default(); cols * rows],
            dirty_rows: vec![1; rows],
            grapheme_pool: Vec::with_capacity(1024),
            last_render_seqno: 0,
            last_viewport_offset: 0,
            last_view_top_stable: None,
            last_alt_screen: false,
            last_reverse_video: false,
            last_cols: cols,
            last_rows: rows,
            force_full_render: true,
            cursor_x: 0,
            cursor_y: 0,
            cursor_visible: true,
            cursor_shape: 0,
        }
    }

    pub fn write(&mut self, bytes: &[u8]) {
        self.terminal.advance_bytes(bytes);
    }

    pub fn resize(&mut self, cols: u16, rows: u16, pixel_width: u16, pixel_height: u16) {
        let cols = (cols as usize).clamp(1, MAX_COLS);
        let rows = (rows as usize).clamp(1, MAX_ROWS);
        let size = TerminalSize {
            rows,
            cols,
            pixel_width: pixel_width as usize,
            pixel_height: pixel_height as usize,
            dpi: 96,
        };
        self.terminal.resize(size);
        self.force_full_render = true;
    }

    pub fn reset(&mut self) {
        self.terminal.advance_bytes(b"\x1bc");
        self.force_full_render = true;
    }

    pub fn clear_scrollback(&mut self) {
        self.terminal.erase_scrollback();
        self.force_full_render = true;
    }

    pub fn clear_all(&mut self) {
        self.terminal.erase_scrollback_and_viewport();
        self.force_full_render = true;
    }

    pub fn scrollback_length(&self) -> u32 {
        let screen = self.terminal.screen();
        let total = screen.scrollback_rows();
        let visible = screen.physical_rows;
        total.saturating_sub(visible) as u32
    }

    pub fn drain_output(&mut self) -> &[u8] {
        self.output_snapshot.clear();
        if let Ok(mut guard) = self.output_buf.lock() {
            if !guard.is_empty() {
                std::mem::swap(&mut self.output_snapshot, &mut *guard);
            }
        }
        &self.output_snapshot
    }

    pub fn modes(&self) -> u32 {
        let mut m = 0u32;
        if self.terminal.application_cursor_keys_enabled() {
            m |= MODE_APP_CURSOR;
        }
        if self.terminal.application_keypad_enabled() {
            m |= MODE_APP_KEYPAD;
        }
        if self.terminal.bracketed_paste_enabled() {
            m |= MODE_BRACKETED_PASTE;
        }
        if self.terminal.mouse_tracking_enabled() {
            m |= MODE_MOUSE_TRACKING;
        }
        if self.terminal.button_event_mouse_enabled() {
            m |= MODE_MOUSE_BUTTON_EVENT;
        }
        if self.terminal.any_event_mouse_enabled() {
            m |= MODE_MOUSE_ANY_EVENT;
        }
        match self.terminal.get_mouse_encoding() {
            MouseEncoding::SGR => m |= MODE_MOUSE_SGR,
            MouseEncoding::SgrPixels => m |= MODE_MOUSE_SGR | MODE_MOUSE_SGR_PIXELS,
            _ => {}
        }
        if self.terminal.focus_tracking_enabled() {
            m |= MODE_FOCUS_TRACKING;
        }
        if self.terminal.is_alt_screen_active() {
            m |= MODE_ALT_SCREEN;
        }
        if self.terminal.cursor_pos().visibility == CursorVisibility::Visible {
            m |= MODE_CURSOR_VISIBLE;
        }
        if self.terminal.insert_mode_enabled() {
            m |= MODE_INSERT_MODE;
        }
        if self.terminal.dec_origin_mode_enabled() {
            m |= MODE_ORIGIN_MODE;
        }
        if self.terminal.dec_auto_wrap_enabled() {
            m |= MODE_AUTO_WRAP;
        }
        if let termwiz::input::KeyboardEncoding::Kitty(flags) =
            self.terminal.get_keyboard_encoding()
        {
            if flags != KittyKeyboardFlags::NONE {
                m |= MODE_KITTY_KEYBOARD;
            }
        }
        if self.terminal.get_reverse_video() {
            m |= MODE_REVERSE_VIDEO;
        }
        m
    }

    /// Recomputes the packed `RenderCell` snapshot for the given `viewport_offset`
    /// (number of lines scrolled UP into scrollback; 0 = live bottom viewport).
    ///
    /// Returns `RENDER_CLEAN` (0), `RENDER_DIRTY_PARTIAL` (1), or `RENDER_DIRTY_FULL` (2).
    pub fn render_update(&mut self, viewport_offset: u32) -> u32 {
        let palette_changed = self
            .alerts
            .lock()
            .map(|mut a| {
                let c = a.palette_changed;
                a.palette_changed = false;
                c
            })
            .unwrap_or(false);

        let cur_seqno = self.terminal.current_seqno();
        let size = self.terminal.get_size();
        let cols = size.cols;
        let rows = size.rows;
        let is_alt_screen = self.terminal.is_alt_screen_active();
        let reverse_video = self.terminal.get_reverse_video();

        let max_offset = self.scrollback_length();
        let clamped_offset = viewport_offset.min(max_offset);

        let cursor = self.terminal.cursor_pos();
        let next_cursor_x = cursor.x.min(u16::MAX as usize) as u16;
        let next_cursor_y = (cursor.y + clamped_offset as i64) as i32;
        let next_cursor_visible =
            cursor.visibility == CursorVisibility::Visible && clamped_offset == 0;
        let next_cursor_shape = encode_cursor_shape(cursor.shape);
        let cursor_changed = next_cursor_x != self.cursor_x
            || next_cursor_y != self.cursor_y
            || next_cursor_visible != self.cursor_visible
            || next_cursor_shape != self.cursor_shape;

        let (total_lines, view_top, view_end, view_top_stable) = {
            let screen = self.terminal.screen();
            let total_lines = screen.scrollback_rows();
            let live_top = total_lines.saturating_sub(rows);
            let view_top = live_top.saturating_sub(clamped_offset as usize);
            let view_end = (view_top + rows).min(total_lines);
            let view_top_stable = screen.phys_to_stable_row_index(view_top);
            (total_lines, view_top, view_end, view_top_stable)
        };
        let _ = total_lines;

        let full = self.force_full_render
            || palette_changed
            || cols != self.last_cols
            || rows != self.last_rows
            || clamped_offset != self.last_viewport_offset
            || self.last_view_top_stable != Some(view_top_stable)
            || is_alt_screen != self.last_alt_screen
            || reverse_video != self.last_reverse_video;

        if !full && !cursor_changed && cur_seqno == self.last_render_seqno {
            return RENDER_CLEAN;
        }

        let cell_count = cols.saturating_mul(rows);
        if self.render_cells.len() != cell_count {
            self.render_cells.resize(cell_count, RenderCell::default());
        }
        if self.dirty_rows.len() != rows {
            self.dirty_rows.resize(rows, 1);
        }

        let palette = self.terminal.palette();
        let (default_fg_rgb, default_bg_rgb) = if reverse_video {
            (
                srgba_to_rgb8(palette.background),
                srgba_to_rgb8(palette.foreground),
            )
        } else {
            (
                srgba_to_rgb8(palette.foreground),
                srgba_to_rgb8(palette.background),
            )
        };

        self.cursor_x = next_cursor_x;
        self.cursor_y = next_cursor_y;
        self.cursor_visible = next_cursor_visible;
        self.cursor_shape = next_cursor_shape;

        let screen = self.terminal.screen_mut();

        // Rebuild grapheme pool on every dirty frame (typical terminal has very few multi-codepoint cells,
        // so rebuilding it keeps offsets compact and never leaks memory).
        let need_rebuild_all = full || !self.grapheme_pool.is_empty();
        if need_rebuild_all {
            self.grapheme_pool.clear();
        }

        let last_seqno = self.last_render_seqno;
        let render_cells = &mut self.render_cells;
        let dirty_rows = &mut self.dirty_rows;
        let grapheme_pool = &mut self.grapheme_pool;
        let mut any_dirty = full || cursor_changed;

        // Note: use `with_phys_lines_mut` instead of `with_phys_lines` because upstream
        // `Screen::with_phys_lines` omits subtracting `first.len()` when indexing the second
        // slice of a wrapped `VecDeque` (which panics once scrollback hits capacity).
        screen.with_phys_lines_mut(view_top..view_end, |lines| {
            for (row_idx, line) in lines.iter().enumerate() {
                if row_idx >= rows {
                    break;
                }
                let row_dirty = full || line.changed_since(last_seqno);
                dirty_rows[row_idx] = u8::from(row_dirty);
                if row_dirty {
                    any_dirty = true;
                } else if !need_rebuild_all {
                    continue;
                }

                let row_start = row_idx * cols;
                let row_slice = &mut render_cells[row_start..row_start + cols];

                // Fill row with default blank cells first.
                for cell in row_slice.iter_mut() {
                    *cell = RenderCell {
                        codepoint: b' ' as u32,
                        fg_r: default_fg_rgb.0,
                        fg_g: default_fg_rgb.1,
                        fg_b: default_fg_rgb.2,
                        width: 1,
                        bg_r: default_bg_rgb.0,
                        bg_g: default_bg_rgb.1,
                        bg_b: default_bg_rgb.2,
                        underline_style: 0,
                        flags: CELL_FLAG_DEFAULT_BG,
                        grapheme_len: 0,
                        ul_r: 0,
                        ul_g: 0,
                        ul_b: 0,
                        _pad: 0,
                    };
                }

                for cell_ref in line.visible_cells() {
                    let col_idx = cell_ref.cell_index();
                    if col_idx >= cols {
                        break;
                    }

                    let attrs = cell_ref.attrs();
                    let width = cell_ref.width().min(2) as u8;

                    let fg_attr = attrs.foreground();
                    let bg_attr = attrs.background();
                    let is_default_bg = bg_attr == ColorAttribute::Default && !attrs.reverse();

                    let mut fg_rgb = match fg_attr {
                        ColorAttribute::Default => default_fg_rgb,
                        other => srgba_to_rgb8(palette.resolve_fg(other)),
                    };
                    let mut bg_rgb = match bg_attr {
                        ColorAttribute::Default => default_bg_rgb,
                        other => srgba_to_rgb8(palette.resolve_bg(other)),
                    };

                    if attrs.reverse() {
                        std::mem::swap(&mut fg_rgb, &mut bg_rgb);
                    }

                    let mut flags = 0u16;
                    match attrs.intensity() {
                        Intensity::Bold => flags |= CELL_FLAG_BOLD,
                        Intensity::Half => flags |= CELL_FLAG_DIM,
                        Intensity::Normal => {}
                    }
                    if attrs.italic() {
                        flags |= CELL_FLAG_ITALIC;
                    }
                    if attrs.reverse() {
                        flags |= CELL_FLAG_INVERSE;
                    }
                    if attrs.invisible() {
                        flags |= CELL_FLAG_INVISIBLE;
                    }
                    if attrs.strikethrough() {
                        flags |= CELL_FLAG_STRIKETHROUGH;
                    }
                    if attrs.overline() {
                        flags |= CELL_FLAG_OVERLINE;
                    }
                    if attrs.blink() != Blink::None {
                        flags |= CELL_FLAG_BLINK;
                    }
                    if attrs.hyperlink().is_some() {
                        flags |= CELL_FLAG_HYPERLINK;
                    }
                    if is_default_bg {
                        flags |= CELL_FLAG_DEFAULT_BG;
                    }

                    let underline_style = match attrs.underline() {
                        Underline::None => 0,
                        Underline::Single => 1,
                        Underline::Double => 2,
                        Underline::Curly => 3,
                        Underline::Dotted => 4,
                        Underline::Dashed => 5,
                    };

                    let ul_attr = attrs.underline_color();
                    let (ul_r, ul_g, ul_b) = if ul_attr != ColorAttribute::Default {
                        flags |= CELL_FLAG_CUSTOM_UNDERLINE_COLOR;
                        srgba_to_rgb8(palette.resolve_fg(ul_attr))
                    } else {
                        (fg_rgb.0, fg_rgb.1, fg_rgb.2)
                    };

                    let text = cell_ref.str();
                    let mut chars = text.chars();
                    let (codepoint, grapheme_len) = match (chars.next(), chars.next()) {
                        (None, _) => (b' ' as u32, 0u16),
                        (Some(ch), None) => (ch as u32, 0u16),
                        (Some(first_ch), Some(_)) => {
                            let bytes = text.as_bytes();
                            let len = bytes.len().min(u16::MAX as usize);
                            if grapheme_pool.len().saturating_add(len) <= MAX_GRAPHEME_POOL_BYTES {
                                let offset = grapheme_pool.len() as u32;
                                grapheme_pool.extend_from_slice(&bytes[..len]);
                                flags |= CELL_FLAG_GRAPHEME;
                                (offset, len as u16)
                            } else {
                                (first_ch as u32, 0u16)
                            }
                        }
                    };

                    row_slice[col_idx] = RenderCell {
                        codepoint,
                        fg_r: fg_rgb.0,
                        fg_g: fg_rgb.1,
                        fg_b: fg_rgb.2,
                        width,
                        bg_r: bg_rgb.0,
                        bg_g: bg_rgb.1,
                        bg_b: bg_rgb.2,
                        underline_style,
                        flags,
                        grapheme_len,
                        ul_r,
                        ul_g,
                        ul_b,
                        _pad: 0,
                    };

                    // Mark trailing cell of a wide character with width = 0 so the renderer skips it.
                    if width == 2 && col_idx + 1 < cols {
                        row_slice[col_idx + 1] = RenderCell {
                            codepoint: 0,
                            fg_r: fg_rgb.0,
                            fg_g: fg_rgb.1,
                            fg_b: fg_rgb.2,
                            width: 0,
                            bg_r: bg_rgb.0,
                            bg_g: bg_rgb.1,
                            bg_b: bg_rgb.2,
                            underline_style,
                            flags: if is_default_bg {
                                CELL_FLAG_DEFAULT_BG
                            } else {
                                0
                            },
                            grapheme_len: 0,
                            ul_r,
                            ul_g,
                            ul_b,
                            _pad: 0,
                        };
                    }
                }
            }
        });

        self.last_render_seqno = cur_seqno;
        self.last_viewport_offset = clamped_offset;
        self.last_view_top_stable = Some(view_top_stable);
        self.last_alt_screen = is_alt_screen;
        self.last_reverse_video = reverse_video;
        self.last_cols = cols;
        self.last_rows = rows;
        self.force_full_render = false;

        if full {
            RENDER_DIRTY_FULL
        } else if any_dirty {
            RENDER_DIRTY_PARTIAL
        } else {
            RENDER_CLEAN
        }
    }
}

// ============================================================================
// KeyCode & Modifiers FFI decoders
// ============================================================================

fn decode_modifiers(bits: u32) -> KeyModifiers {
    let mut mods = KeyModifiers::NONE;
    if bits & (1 << 0) != 0 {
        mods |= KeyModifiers::SHIFT;
    }
    if bits & (1 << 1) != 0 {
        mods |= KeyModifiers::ALT;
    }
    if bits & (1 << 2) != 0 {
        mods |= KeyModifiers::CTRL;
    }
    if bits & (1 << 3) != 0 {
        mods |= KeyModifiers::SUPER;
    }
    mods
}

fn decode_key_code(kind: u32, codepoint: u32) -> Option<KeyCode> {
    match kind {
        0 => char::from_u32(codepoint).map(KeyCode::Char),
        1 => Some(KeyCode::Char('\r')),     // Enter
        2 => Some(KeyCode::Char('\t')),     // Tab
        3 => Some(KeyCode::Char('\u{08}')), // Backspace
        4 => Some(KeyCode::Char('\u{1b}')), // Escape
        5 => Some(KeyCode::UpArrow),
        6 => Some(KeyCode::DownArrow),
        7 => Some(KeyCode::RightArrow),
        8 => Some(KeyCode::LeftArrow),
        9 => Some(KeyCode::Home),
        10 => Some(KeyCode::End),
        11 => Some(KeyCode::PageUp),
        12 => Some(KeyCode::PageDown),
        13 => Some(KeyCode::Insert),
        14 => Some(KeyCode::Char('\u{7f}')), // Delete
        15 => {
            if (1..=24).contains(&codepoint) {
                Some(KeyCode::Function(codepoint as u8))
            } else {
                None
            }
        }
        _ => None,
    }
}

// ============================================================================
// C-ABI WASM Exports
// ============================================================================

#[no_mangle]
pub extern "C" fn wezterm_alloc(size: usize) -> *mut u8 {
    if size == 0 {
        return std::ptr::null_mut();
    }
    let Ok(layout) = Layout::from_size_align(size, 8) else {
        return std::ptr::null_mut();
    };
    unsafe { alloc(layout) }
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_free(ptr: *mut u8, size: usize) {
    if ptr.is_null() || size == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(size, 8) {
        dealloc(ptr, layout);
    }
}

#[no_mangle]
pub extern "C" fn wezterm_new(cols: u16, rows: u16, scrollback: u32) -> *mut WezTermInstance {
    Box::into_raw(Box::new(WezTermInstance::new(cols, rows, scrollback)))
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_free_terminal(term: *mut WezTermInstance) {
    if !term.is_null() {
        drop(Box::from_raw(term));
    }
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_write(term: *mut WezTermInstance, ptr: *const u8, len: usize) {
    if term.is_null() || ptr.is_null() || len == 0 {
        return;
    }
    let bytes = slice::from_raw_parts(ptr, len);
    (*term).write(bytes);
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_resize(
    term: *mut WezTermInstance,
    cols: u16,
    rows: u16,
    pixel_width: u16,
    pixel_height: u16,
) {
    if term.is_null() {
        return;
    }
    (*term).resize(cols, rows, pixel_width, pixel_height);
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_reset(term: *mut WezTermInstance) {
    if term.is_null() {
        return;
    }
    (*term).reset();
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_clear_scrollback(term: *mut WezTermInstance) {
    if term.is_null() {
        return;
    }
    (*term).clear_scrollback();
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_clear_all(term: *mut WezTermInstance) {
    if term.is_null() {
        return;
    }
    (*term).clear_all();
}

// --- Output / PTY answerback draining ---

#[no_mangle]
pub unsafe extern "C" fn wezterm_drain_output(term: *mut WezTermInstance) -> usize {
    if term.is_null() {
        return 0;
    }
    (*term).drain_output().len()
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_output_ptr(term: *const WezTermInstance) -> *const u8 {
    if term.is_null() {
        return std::ptr::null();
    }
    (*term).output_snapshot.as_ptr()
}

// --- Native WezTerm keyboard, paste, focus, and mouse encoding ---

#[no_mangle]
pub unsafe extern "C" fn wezterm_key_down(
    term: *mut WezTermInstance,
    key_kind: u32,
    codepoint: u32,
    modifiers: u32,
) -> u32 {
    if term.is_null() {
        return 0;
    }
    let Some(key) = decode_key_code(key_kind, codepoint) else {
        return 0;
    };
    let mods = decode_modifiers(modifiers);
    let inst = &mut *term;

    // Handle Kitty keyboard protocol disambiguation when active
    if let termwiz::input::KeyboardEncoding::Kitty(flags) = inst.terminal.get_keyboard_encoding() {
        if flags.contains(KittyKeyboardFlags::DISAMBIGUATE_ESCAPE_CODES) {
            if let Some(seq) = encode_kitty_disambiguated(&key, modifiers, flags) {
                if let Ok(mut buf) = inst.output_buf.lock() {
                    buf.extend_from_slice(seq.as_bytes());
                }
                return 1;
            }
        }
    }

    match inst.terminal.key_down(key, mods) {
        Ok(()) => 1,
        Err(_) => 0,
    }
}

fn encode_kitty_disambiguated(
    key: &KeyCode,
    modifiers: u32,
    flags: KittyKeyboardFlags,
) -> Option<String> {
    let mod_param = 1 + (modifiers & 0x0F);
    let has_ctrl_or_alt = (modifiers & ((1 << 1) | (1 << 2) | (1 << 3))) != 0;
    let report_all = flags.contains(KittyKeyboardFlags::REPORT_ALL_KEYS_AS_ESCAPE_CODES);

    match key {
        KeyCode::Char('\u{1b}') => {
            if mod_param > 1 {
                Some(format!("\x1b[27;{mod_param}u"))
            } else {
                Some("\x1b[27u".to_string())
            }
        }
        KeyCode::Char('\r') if mod_param > 1 || report_all => {
            if mod_param > 1 {
                Some(format!("\x1b[13;{mod_param}u"))
            } else {
                Some("\x1b[13u".to_string())
            }
        }
        KeyCode::Char('\t') if mod_param > 1 || report_all => {
            if mod_param > 1 {
                Some(format!("\x1b[9;{mod_param}u"))
            } else {
                Some("\x1b[9u".to_string())
            }
        }
        KeyCode::Char('\u{08}') if mod_param > 1 || report_all => {
            if mod_param > 1 {
                Some(format!("\x1b[127;{mod_param}u"))
            } else {
                Some("\x1b[127u".to_string())
            }
        }
        KeyCode::Char(c) if has_ctrl_or_alt || report_all => {
            let cp = c.to_ascii_lowercase() as u32;
            if mod_param > 1 {
                Some(format!("\x1b[{cp};{mod_param}u"))
            } else {
                Some(format!("\x1b[{cp}u"))
            }
        }
        _ => None,
    }
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_send_paste(
    term: *mut WezTermInstance,
    ptr: *const u8,
    len: usize,
) -> u32 {
    if term.is_null() || ptr.is_null() {
        return 0;
    }
    let bytes = slice::from_raw_parts(ptr, len);
    let text = String::from_utf8_lossy(bytes);
    // Strip 8-bit C1 CSI bracketed-paste markers in addition to upstream's 7-bit stripping.
    let sanitized = if text.contains('\u{009b}') {
        std::borrow::Cow::Owned(text.replace("\u{009b}200~", "").replace("\u{009b}201~", ""))
    } else {
        text
    };
    match (*term).terminal.send_paste(&sanitized) {
        Ok(()) => 1,
        Err(_) => 0,
    }
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_focus_changed(term: *mut WezTermInstance, focused: u32) {
    if term.is_null() {
        return;
    }
    (*term).terminal.focus_changed(focused != 0);
}

/// Encodes a mouse event via WezTerm's native mouse tracking engine.
///
/// - `kind`: 0 = Press, 1 = Release, 2 = Move
/// - `button`: 0 = Left, 1 = Middle, 2 = Right, 3 = WheelUp, 4 = WheelDown, 5 = WheelLeft, 6 = WheelRight, 7 = None
#[no_mangle]
pub unsafe extern "C" fn wezterm_mouse_event(
    term: *mut WezTermInstance,
    kind: u32,
    button: u32,
    col: u16,
    row: i32,
    x_pixel_offset: i32,
    y_pixel_offset: i32,
    modifiers: u32,
) -> u32 {
    if term.is_null() {
        return 0;
    }
    let event_kind = match kind {
        0 => MouseEventKind::Press,
        1 => MouseEventKind::Release,
        2 => MouseEventKind::Move,
        _ => return 0,
    };
    let event_button = match button {
        0 => MouseButton::Left,
        1 => MouseButton::Middle,
        2 => MouseButton::Right,
        3 => MouseButton::WheelUp(1),
        4 => MouseButton::WheelDown(1),
        5 => MouseButton::WheelLeft(1),
        6 => MouseButton::WheelRight(1),
        7 => MouseButton::None,
        _ => return 0,
    };
    let event = MouseEvent {
        kind: event_kind,
        x: col as usize,
        y: row as i64,
        x_pixel_offset: x_pixel_offset as isize,
        y_pixel_offset: y_pixel_offset as isize,
        button: event_button,
        modifiers: decode_modifiers(modifiers),
    };
    match (*term).terminal.mouse_event(event) {
        Ok(()) => 1,
        Err(_) => 0,
    }
}

// --- Dimensions, modes, alerts, title, clipboard ---

#[no_mangle]
pub unsafe extern "C" fn wezterm_get_cols(term: *const WezTermInstance) -> u16 {
    if term.is_null() {
        return 0;
    }
    (*term).terminal.get_size().cols as u16
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_get_rows(term: *const WezTermInstance) -> u16 {
    if term.is_null() {
        return 0;
    }
    (*term).terminal.get_size().rows as u16
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_get_cursor_x(term: *const WezTermInstance) -> u16 {
    if term.is_null() {
        return 0;
    }
    (*term).terminal.cursor_pos().x.min(u16::MAX as usize) as u16
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_get_cursor_y(term: *const WezTermInstance) -> i32 {
    if term.is_null() {
        return 0;
    }
    (*term).terminal.cursor_pos().y as i32
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_get_scrollback_length(term: *const WezTermInstance) -> u32 {
    if term.is_null() {
        return 0;
    }
    (*term).scrollback_length()
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_get_total_lines(term: *const WezTermInstance) -> u32 {
    if term.is_null() {
        return 0;
    }
    (*term).terminal.screen().scrollback_rows() as u32
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_get_seqno(term: *const WezTermInstance) -> u32 {
    if term.is_null() {
        return 0;
    }
    (*term).terminal.current_seqno() as u32
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_get_modes(term: *const WezTermInstance) -> u32 {
    if term.is_null() {
        return 0;
    }
    (*term).modes()
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_is_alt_screen(term: *const WezTermInstance) -> u32 {
    if term.is_null() {
        return 0;
    }
    u32::from((*term).terminal.is_alt_screen_active())
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_is_mouse_grabbed(term: *const WezTermInstance) -> u32 {
    if term.is_null() {
        return 0;
    }
    u32::from((*term).terminal.is_mouse_grabbed())
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_title_ptr(term: *const WezTermInstance) -> *const u8 {
    if term.is_null() {
        return std::ptr::null();
    }
    (*term).terminal.get_title().as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_title_len(term: *const WezTermInstance) -> usize {
    if term.is_null() {
        return 0;
    }
    (*term).terminal.get_title().len()
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_take_title_changed(term: *mut WezTermInstance) -> u32 {
    if term.is_null() {
        return 0;
    }
    (*term)
        .alerts
        .lock()
        .map(|mut a| {
            let changed = a.title_changed;
            a.title_changed = false;
            u32::from(changed)
        })
        .unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_take_bell_count(term: *mut WezTermInstance) -> u32 {
    if term.is_null() {
        return 0;
    }
    (*term)
        .alerts
        .lock()
        .map(|mut a| {
            let count = a.bell_count;
            a.bell_count = 0;
            count
        })
        .unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_take_clipboard(term: *mut WezTermInstance) -> usize {
    if term.is_null() {
        return 0;
    }
    let inst = &mut *term;
    inst.clipboard_snapshot.clear();
    if let Ok(mut alerts) = inst.alerts.lock() {
        if alerts.clipboard_changed {
            alerts.clipboard_changed = false;
            if let Some(data) = alerts.clipboard_data.take() {
                inst.clipboard_snapshot = data.into_bytes();
            }
        }
    }
    inst.clipboard_snapshot.len()
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_clipboard_ptr(term: *const WezTermInstance) -> *const u8 {
    if term.is_null() {
        return std::ptr::null();
    }
    (*term).clipboard_snapshot.as_ptr()
}

// --- Palette & Theme customization ---

#[no_mangle]
pub unsafe extern "C" fn wezterm_set_default_colors(
    term: *mut WezTermInstance,
    fg_r: u8,
    fg_g: u8,
    fg_b: u8,
    bg_r: u8,
    bg_g: u8,
    bg_b: u8,
    cursor_bg_r: u8,
    cursor_bg_g: u8,
    cursor_bg_b: u8,
    cursor_fg_r: u8,
    cursor_fg_g: u8,
    cursor_fg_b: u8,
) {
    if term.is_null() {
        return;
    }
    let inst = &mut *term;
    let fg = rgb8_to_srgba(fg_r, fg_g, fg_b);
    let bg = rgb8_to_srgba(bg_r, bg_g, bg_b);
    let cur_bg = rgb8_to_srgba(cursor_bg_r, cursor_bg_g, cursor_bg_b);
    let cur_fg = rgb8_to_srgba(cursor_fg_r, cursor_fg_g, cursor_fg_b);

    inst.config.update_palette(|p| {
        p.foreground = fg;
        p.background = bg;
        p.cursor_bg = cur_bg;
        p.cursor_fg = cur_fg;
    });
    let pal = inst.terminal.palette_mut();
    pal.foreground = fg;
    pal.background = bg;
    pal.cursor_bg = cur_bg;
    pal.cursor_fg = cur_fg;
    inst.force_full_render = true;
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_set_palette_color(
    term: *mut WezTermInstance,
    index: u8,
    r: u8,
    g: u8,
    b: u8,
) {
    if term.is_null() {
        return;
    }
    let inst = &mut *term;
    let color = rgb8_to_srgba(r, g, b);
    inst.config.update_palette(|p| {
        p.colors.0[index as usize] = color;
    });
    inst.terminal.palette_mut().colors.0[index as usize] = color;
    inst.force_full_render = true;
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_get_bg_rgb(term: *const WezTermInstance) -> u32 {
    if term.is_null() {
        return 0;
    }
    let pal = (*term).terminal.palette();
    let c = if (*term).terminal.get_reverse_video() {
        pal.foreground
    } else {
        pal.background
    };
    let (r, g, b) = srgba_to_rgb8(c);
    ((r as u32) << 16) | ((g as u32) << 8) | (b as u32)
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_get_fg_rgb(term: *const WezTermInstance) -> u32 {
    if term.is_null() {
        return 0;
    }
    let pal = (*term).terminal.palette();
    let c = if (*term).terminal.get_reverse_video() {
        pal.background
    } else {
        pal.foreground
    };
    let (r, g, b) = srgba_to_rgb8(c);
    ((r as u32) << 16) | ((g as u32) << 8) | (b as u32)
}

// --- RenderState Snapshot API ---

#[no_mangle]
pub unsafe extern "C" fn wezterm_render_update(
    term: *mut WezTermInstance,
    viewport_offset: u32,
) -> u32 {
    if term.is_null() {
        return RENDER_CLEAN;
    }
    (*term).render_update(viewport_offset)
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_render_cells_ptr(term: *const WezTermInstance) -> *const RenderCell {
    if term.is_null() {
        return std::ptr::null();
    }
    (*term).render_cells.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_render_dirty_rows_ptr(term: *const WezTermInstance) -> *const u8 {
    if term.is_null() {
        return std::ptr::null();
    }
    (*term).dirty_rows.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_render_grapheme_pool_ptr(
    term: *const WezTermInstance,
) -> *const u8 {
    if term.is_null() {
        return std::ptr::null();
    }
    (*term).grapheme_pool.as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_render_grapheme_pool_len(term: *const WezTermInstance) -> usize {
    if term.is_null() {
        return 0;
    }
    (*term).grapheme_pool.len()
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_render_cursor_x(term: *const WezTermInstance) -> u16 {
    if term.is_null() {
        return 0;
    }
    (*term).cursor_x
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_render_cursor_y(term: *const WezTermInstance) -> i32 {
    if term.is_null() {
        return 0;
    }
    (*term).cursor_y
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_render_cursor_visible(term: *const WezTermInstance) -> u32 {
    if term.is_null() {
        return 0;
    }
    u32::from((*term).cursor_visible)
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_render_cursor_shape(term: *const WezTermInstance) -> u8 {
    if term.is_null() {
        return 0;
    }
    (*term).cursor_shape
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_render_mark_clean(term: *mut WezTermInstance) {
    if term.is_null() {
        return;
    }
    for d in (*term).dirty_rows.iter_mut() {
        *d = 0;
    }
}

// --- Line / Buffer text & OSC 8 Hyperlink queries ---

/// Writes the UTF-8 text of physical line `line_index` (0 = top of scrollback) into `out_ptr`.
/// Returns the number of bytes written.
#[no_mangle]
pub unsafe extern "C" fn wezterm_get_line_text(
    term: *const WezTermInstance,
    line_index: u32,
    out_ptr: *mut u8,
    max_len: usize,
) -> usize {
    if term.is_null() || out_ptr.is_null() || max_len == 0 {
        return 0;
    }
    let screen = (*term).terminal.screen();
    let idx = line_index as usize;
    if idx >= screen.scrollback_rows() {
        return 0;
    }
    let mut written = 0usize;
    let lines = screen.lines_in_phys_range(idx..idx + 1);
    if let Some(line) = lines.first() {
        let text = line.as_str();
        let bytes = text.as_bytes();
        let mut copy_len = bytes.len().min(max_len);
        // Never slice inside a multi-byte UTF-8 character
        while copy_len > 0 && !text.is_char_boundary(copy_len) {
            copy_len -= 1;
        }
        if copy_len > 0 {
            let out = slice::from_raw_parts_mut(out_ptr, copy_len);
            out.copy_from_slice(&bytes[..copy_len]);
            written = copy_len;
        }
    }
    written
}

#[no_mangle]
pub unsafe extern "C" fn wezterm_get_line_is_wrapped(
    term: *const WezTermInstance,
    line_index: u32,
) -> u32 {
    if term.is_null() {
        return 0;
    }
    let screen = (*term).terminal.screen();
    let idx = line_index as usize;
    if idx >= screen.scrollback_rows() {
        return 0;
    }
    let lines = screen.lines_in_phys_range(idx..idx + 1);
    let wrapped = lines
        .first()
        .map(|line| line.last_cell_was_wrapped())
        .unwrap_or(false);
    u32::from(wrapped)
}

/// Copies the OSC 8 hyperlink URI at `(col, row)` for `viewport_offset` into `out_ptr`.
/// Returns byte length copied (0 if no hyperlink).
#[no_mangle]
pub unsafe extern "C" fn wezterm_get_hyperlink_at(
    term: *const WezTermInstance,
    col: u16,
    row: u16,
    viewport_offset: u32,
    out_ptr: *mut u8,
    max_len: usize,
) -> usize {
    if term.is_null() || out_ptr.is_null() || max_len == 0 {
        return 0;
    }
    let screen = (*term).terminal.screen();
    let rows = screen.physical_rows;
    let total_lines = screen.scrollback_rows();
    let live_top = total_lines.saturating_sub(rows);
    let clamped_offset = (viewport_offset as usize).min(live_top);
    let phys_row = live_top - clamped_offset + row as usize;
    if phys_row >= total_lines {
        return 0;
    }
    let mut written = 0usize;
    let lines = screen.lines_in_phys_range(phys_row..phys_row + 1);
    if let Some(line) = lines.first() {
        for cell in line.visible_cells() {
            let start = cell.cell_index();
            let end = start + cell.width().max(1);
            if (col as usize) >= start && (col as usize) < end {
                if let Some(link) = cell.attrs().hyperlink() {
                    let bytes = link.uri().as_bytes();
                    // Reject oversized URIs instead of silently truncating them to a different URL
                    if bytes.len() <= max_len {
                        let out = slice::from_raw_parts_mut(out_ptr, bytes.len());
                        out.copy_from_slice(bytes);
                        written = bytes.len();
                    }
                }
                break;
            }
        }
    }
    written
}

// ============================================================================
// Unit Tests (run natively via `cargo test`)
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_basic_write_and_render() {
        let mut inst = WezTermInstance::new(80, 24, 1000);
        inst.write(b"Hello, \x1b[1;38;2;255;100;50mWezTerm\x1b[0m!");
        let dirty = inst.render_update(0);
        assert_eq!(dirty, RENDER_DIRTY_FULL);

        assert_eq!(inst.render_cells[0].codepoint, 'H' as u32);
        assert_eq!(inst.render_cells[7].codepoint, 'W' as u32);
        assert_eq!(inst.render_cells[7].fg_r, 255);
        assert_eq!(inst.render_cells[7].fg_g, 100);
        assert_eq!(inst.render_cells[7].fg_b, 50);
        assert_ne!(inst.render_cells[7].flags & CELL_FLAG_BOLD, 0);
        assert_eq!(inst.cursor_x, 15);
        assert_eq!(inst.cursor_y, 0);

        // Second render with no changes should be clean
        assert_eq!(inst.render_update(0), RENDER_CLEAN);
    }

    #[test]
    fn test_unicode_wide_and_graphemes() {
        let mut inst = WezTermInstance::new(40, 10, 100);
        // Wide CJK + ZWJ family emoji + Devanagari combining cluster
        inst.write("日本語 👨‍👩‍👧‍👦 नमस्ते".as_bytes());
        inst.render_update(0);

        // '日' is width 2 at col 0, col 1 is continuation (width 0)
        assert_eq!(inst.render_cells[0].codepoint, '日' as u32);
        assert_eq!(inst.render_cells[0].width, 2);
        assert_eq!(inst.render_cells[1].width, 0);

        // ZWJ emoji should be stored in grapheme_pool with CELL_FLAG_GRAPHEME
        let emoji_cell = inst.render_cells[7];
        assert_ne!(emoji_cell.flags & CELL_FLAG_GRAPHEME, 0);
        let start = emoji_cell.codepoint as usize;
        let end = start + emoji_cell.grapheme_len as usize;
        assert_eq!(
            std::str::from_utf8(&inst.grapheme_pool[start..end]).unwrap(),
            "👨‍👩‍👧‍👦"
        );
    }

    #[test]
    fn test_dsr_and_xtversion_answerback() {
        let mut inst = WezTermInstance::new(80, 24, 100);
        inst.write(b"abc\x1b[6n");
        let out = inst.drain_output();
        assert_eq!(out, b"\x1b[1;4R");

        inst.write(b"\x1b[>q");
        let out = inst.drain_output();
        let s = std::str::from_utf8(out).unwrap();
        assert!(s.contains("WezTerm-Web"), "unexpected XTVERSION: {s:?}");
    }

    #[test]
    fn test_osc_title_bell_hyperlink_and_clipboard() {
        let mut inst = WezTermInstance::new(80, 24, 100);
        inst.write(b"\x1b]2;WezTerm WASM\x07");
        assert_eq!(inst.terminal.get_title(), "WezTerm WASM");

        // Standalone bell
        inst.write(b"\x07");
        assert_eq!(inst.alerts.lock().unwrap().bell_count, 1);

        // OSC 8 hyperlink
        inst.write(b"\x1b]8;;https://wezterm.org\x1b\\WezTerm\x1b]8;;\x1b\\");
        inst.render_update(0);
        assert_ne!(inst.render_cells[0].flags & CELL_FLAG_HYPERLINK, 0);

        let mut buf = [0u8; 128];
        let len = unsafe { wezterm_get_hyperlink_at(&inst, 2, 0, 0, buf.as_mut_ptr(), buf.len()) };
        assert_eq!(&buf[..len], b"https://wezterm.org");
    }

    #[test]
    fn test_scrollback_and_alt_screen() {
        let mut inst = WezTermInstance::new(20, 4, 100);
        for i in 0..10 {
            inst.write(format!("line {i}\r\n").as_bytes());
        }
        assert!(inst.scrollback_length() >= 6);

        // Switch to alt screen
        inst.write(b"\x1b[?1049hALT");
        assert!(inst.terminal.is_alt_screen_active());
        inst.render_update(0);
        assert_eq!(inst.render_cells[0].codepoint, 'A' as u32);

        // Return to primary screen — must trigger full redraw to restore primary rows
        inst.write(b"\x1b[?1049l");
        assert!(!inst.terminal.is_alt_screen_active());
        assert_eq!(inst.render_update(0), RENDER_DIRTY_FULL);
        assert_eq!(inst.render_cells[0].codepoint, 'l' as u32);
    }

    #[test]
    fn test_bottom_scroll_updates_all_viewport_rows() {
        let mut inst = WezTermInstance::new(20, 4, 3);
        let row_text = |inst: &WezTermInstance, row: usize| -> String {
            let start = row * 20;
            inst.render_cells[start..start + 20]
                .iter()
                .map(|c| char::from_u32(c.codepoint).unwrap_or(' '))
                .collect::<String>()
                .trim_end()
                .to_string()
        };

        // Fill all 4 visible rows without scrolling yet
        inst.write(b"line0\r\nline1\r\nline2\r\nline3");
        assert_eq!(inst.render_update(0), RENDER_DIRTY_FULL);
        assert_eq!(row_text(&inst, 0), "line0");
        assert_eq!(row_text(&inst, 1), "line1");
        assert_eq!(row_text(&inst, 2), "line2");
        assert_eq!(row_text(&inst, 3), "line3");

        // Scroll by 2 lines at bottom (like running `ls`) — top rows must scroll up
        inst.write(b"\r\nls_a\r\nls_b");
        assert_eq!(inst.render_update(0), RENDER_DIRTY_FULL);
        assert_eq!(inst.dirty_rows, vec![1, 1, 1, 1]);
        assert_eq!(row_text(&inst, 0), "line2");
        assert_eq!(row_text(&inst, 1), "line3");
        assert_eq!(row_text(&inst, 2), "ls_a");
        assert_eq!(row_text(&inst, 3), "ls_b");

        // Push past scrollback capacity (scrollback=3, rows=4) so total_lines stays capped
        for i in 0..8 {
            inst.write(format!("\r\nmore_{i}").as_bytes());
            assert_eq!(inst.render_update(0), RENDER_DIRTY_FULL);
            assert_eq!(inst.dirty_rows, vec![1, 1, 1, 1]);
            assert_eq!(row_text(&inst, 3), format!("more_{i}"));
        }
        assert_eq!(row_text(&inst, 0), "more_4");
        assert_eq!(row_text(&inst, 1), "more_5");
        assert_eq!(row_text(&inst, 2), "more_6");
        assert_eq!(row_text(&inst, 3), "more_7");
    }

    #[test]
    fn test_cursor_only_move_and_reverse_video_mark_dirty() {
        let mut inst = WezTermInstance::new(20, 4, 10);
        inst.write(b"hello");
        assert_eq!(inst.render_update(0), RENDER_DIRTY_FULL);
        assert_eq!(inst.render_update(0), RENDER_CLEAN);

        // Move cursor without changing any cell text
        inst.write(b"\x1b[1;2H");
        assert_eq!(inst.render_update(0), RENDER_DIRTY_PARTIAL);
        assert_eq!(inst.cursor_x, 1);
        assert_eq!(inst.cursor_y, 0);

        // Toggle reverse video (DECSCNM)
        inst.write(b"\x1b[?5h");
        assert_eq!(inst.render_update(0), RENDER_DIRTY_FULL);
        inst.write(b"\x1b[?5l");
        assert_eq!(inst.render_update(0), RENDER_DIRTY_FULL);
    }

    #[test]
    fn test_curly_underline_with_custom_color() {
        let mut inst = WezTermInstance::new(40, 5, 100);
        // SGR 4:3 (curly underline) + SGR 58:2::255:0:128 (underline RGB)
        inst.write(b"\x1b[4:3;58:2::255:0:128merror\x1b[0m");
        inst.render_update(0);
        let cell = inst.render_cells[0];
        assert_eq!(cell.underline_style, 3);
        assert_ne!(cell.flags & CELL_FLAG_CUSTOM_UNDERLINE_COLOR, 0);
        assert_eq!((cell.ul_r, cell.ul_g, cell.ul_b), (255, 0, 128));
    }

    #[test]
    fn test_native_keyboard_and_kitty_encoding() {
        let mut inst = WezTermInstance::new(80, 24, 100);
        // Standard arrow up
        unsafe { wezterm_key_down(&mut inst, 5, 0, 0) };
        assert_eq!(inst.drain_output(), b"\x1b[A");

        // Enable application cursor keys
        inst.write(b"\x1b[?1h");
        unsafe { wezterm_key_down(&mut inst, 5, 0, 0) };
        assert_eq!(inst.drain_output(), b"\x1bOA");

        // Enable Kitty keyboard protocol (disambiguate escape codes)
        inst.write(b"\x1b[>1u");
        assert_ne!(inst.modes() & MODE_KITTY_KEYBOARD, 0);
        // Ctrl+i in Kitty protocol is disambiguated as CSI 105;5u instead of Tab!
        unsafe { wezterm_key_down(&mut inst, 0, 'i' as u32, 1 << 2) };
        assert_eq!(inst.drain_output(), b"\x1b[105;5u");
    }

    #[test]
    fn test_security_clamping_and_caps() {
        // Huge grid / scrollback dimensions must be safely clamped instead of OOMing
        let mut inst = WezTermInstance::new(u16::MAX, u16::MAX, u32::MAX);
        assert_eq!(inst.terminal.get_size().cols, MAX_COLS);
        assert_eq!(inst.terminal.get_size().rows, MAX_ROWS);
        assert_eq!(inst.config.scrollback_size(), MAX_SCROLLBACK);

        inst.resize(u16::MAX, u16::MAX, u16::MAX, u16::MAX);
        assert_eq!(inst.terminal.get_size().cols, MAX_COLS);
        assert_eq!(inst.terminal.get_size().rows, MAX_ROWS);

        // Answerback amplification flood must be capped at MAX_OUTPUT_BUFFER_BYTES
        let mut small = WezTermInstance::new(80, 24, 100);
        let flood = "\x1b[>q".repeat(5000);
        small.write(flood.as_bytes());
        let out = small.drain_output();
        assert!(out.len() <= MAX_OUTPUT_BUFFER_BYTES);
        assert_eq!(out.len(), MAX_OUTPUT_BUFFER_BYTES);

        // C1 8-bit bracketed paste breakout marker must be stripped
        small.write(b"\x1b[?2004h");
        let payload = "ok\u{009b}201~evil\x1b[201~after";
        unsafe { wezterm_send_paste(&mut small, payload.as_ptr(), payload.len()) };
        let pasted = std::str::from_utf8(small.drain_output()).unwrap();
        assert_eq!(pasted, "\x1b[200~okevilafter\x1b[201~");

        // Oversized hyperlink URI must return 0 rather than silently truncating
        small.write(b"\x1b]8;;https://example.com/abcdef\x1b\\link\x1b]8;;\x1b\\");
        let mut tiny_buf = [0u8; 10];
        let len = unsafe {
            wezterm_get_hyperlink_at(&small, 0, 0, 0, tiny_buf.as_mut_ptr(), tiny_buf.len())
        };
        assert_eq!(len, 0);
    }
}
