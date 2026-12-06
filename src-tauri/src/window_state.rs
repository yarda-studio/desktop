//! Main window geometry restoration and persistence across launches.
//!
//! Replaces the old unconditional `fit_main_window_to_screen` (which shrank
//! smaller Windows displays down near the 720x520 minimum on every boot and
//! discarded user resizes). Now:
//! - On first launch, sizes the window comfortably within the monitor's usable
//!   `work_area()` (auto-maximizing only on genuinely cramped displays).
//! - Tracks non-minimized, non-maximized size and position while open.
//! - Saves the latest geometry when closed or on app exit, and restores it
//!   on the next launch before showing the window.

use crate::db::Database;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, Monitor, WebviewWindow, WindowEvent};

const WINDOW_STATE_META_KEY: &str = "main_window_state";
const DEFAULT_WIDTH: f64 = 1280.0;
const DEFAULT_HEIGHT: f64 = 800.0;
const MIN_WIDTH: f64 = 720.0;
const MIN_HEIGHT: f64 = 520.0;
const SANE_FLOOR_W: f64 = 480.0;
const SANE_FLOOR_H: f64 = 360.0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MainWindowState {
    pub width: f64,
    pub height: f64,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub maximized: bool,
}

impl Default for MainWindowState {
    fn default() -> Self {
        Self {
            width: DEFAULT_WIDTH,
            height: DEFAULT_HEIGHT,
            x: None,
            y: None,
            maximized: false,
        }
    }
}

/// In-memory snapshot of the main window's latest valid normal bounds + maximized flag.
pub struct WindowTracker {
    state: Mutex<MainWindowState>,
}

impl WindowTracker {
    pub fn new(initial: MainWindowState) -> Self {
        Self {
            state: Mutex::new(initial),
        }
    }

    fn update_normal(&self, width: f64, height: f64, pos: Option<(i32, i32)>) {
        if width < SANE_FLOOR_W || height < SANE_FLOOR_H {
            return;
        }
        let mut guard = crate::lock_unpoisoned(&self.state);
        guard.width = width;
        guard.height = height;
        if let Some((x, y)) = pos {
            guard.x = Some(x);
            guard.y = Some(y);
        }
        guard.maximized = false;
    }

    fn set_maximized(&self, maximized: bool) {
        let mut guard = crate::lock_unpoisoned(&self.state);
        guard.maximized = maximized;
    }

    fn snapshot(&self) -> MainWindowState {
        crate::lock_unpoisoned(&self.state).clone()
    }
}

#[derive(Debug, Clone, Copy)]
struct MonitorBounds {
    work_x: i32,
    work_y: i32,
    work_w: u32,
    work_h: u32,
    scale: f64,
}

impl MonitorBounds {
    fn from_monitor(m: &Monitor) -> Self {
        let wa = m.work_area();
        Self {
            work_x: wa.position.x,
            work_y: wa.position.y,
            work_w: wa.size.width,
            work_h: wa.size.height,
            scale: m.scale_factor().max(1.0),
        }
    }

    fn usable_logical(self) -> (f64, f64) {
        let work_logical_w = (self.work_w as f64 / self.scale).floor();
        let work_logical_h = (self.work_h as f64 / self.scale).floor();
        let (chrome_w, chrome_h) = if cfg!(target_os = "macos") {
            (0.0, 28.0)
        } else {
            // Standard Windows/Linux frame borders + title bar height around inner client area.
            (16.0, 40.0)
        };
        (
            (work_logical_w - chrome_w).max(SANE_FLOOR_W),
            (work_logical_h - chrome_h).max(SANE_FLOOR_H),
        )
    }

    fn contains_window_handle(self, x: i32, y: i32, logical_w: f64) -> bool {
        let phys_w = (logical_w * self.scale).round() as i32;
        let min_x = self.work_x - (phys_w / 2);
        let max_x = self.work_x + self.work_w as i32 - 80;
        let min_y = self.work_y;
        let max_y = self.work_y + self.work_h as i32 - 48;
        x >= min_x && x <= max_x && y >= min_y && y <= max_y
    }
}

#[derive(Debug, Clone, PartialEq)]
struct ResolvedBounds {
    width: f64,
    height: f64,
    min_width: f64,
    min_height: f64,
    position: Option<(i32, i32)>,
    maximized: bool,
}

fn resolve_initial_bounds(
    saved: Option<&MainWindowState>,
    monitors: &[MonitorBounds],
    primary_idx: usize,
) -> ResolvedBounds {
    let fallback_monitor = MonitorBounds {
        work_x: 0,
        work_y: 0,
        work_w: 1920,
        work_h: 1080,
        scale: 1.0,
    };

    let target_idx = saved
        .and_then(|s| match (s.x, s.y) {
            (Some(x), Some(y)) => monitors
                .iter()
                .position(|m| m.contains_window_handle(x, y, s.width)),
            _ => None,
        })
        .unwrap_or(primary_idx);

    let monitor = monitors
        .get(target_idx)
        .or_else(|| monitors.first())
        .copied()
        .unwrap_or(fallback_monitor);

    let (usable_w, usable_h) = monitor.usable_logical();
    let min_width = MIN_WIDTH.min(usable_w);
    let min_height = MIN_HEIGHT.min(usable_h);

    if let Some(s) = saved.filter(|s| s.width >= SANE_FLOOR_W && s.height >= SANE_FLOOR_H) {
        let width = s.width.clamp(min_width, usable_w);
        let height = s.height.clamp(min_height, usable_h);
        let position = match (s.x, s.y) {
            (Some(x), Some(y))
                if monitors
                    .iter()
                    .any(|m| m.contains_window_handle(x, y, width)) =>
            {
                Some((x, y))
            }
            _ => None,
        };
        return ResolvedBounds {
            width,
            height,
            min_width,
            min_height,
            position,
            maximized: s.maximized,
        };
    }

    let width = DEFAULT_WIDTH.min(usable_w).max(min_width);
    let height = DEFAULT_HEIGHT.min(usable_h).max(min_height);
    let auto_maximize = usable_w < 1024.0 || usable_h < 600.0;

    ResolvedBounds {
        width,
        height,
        min_width,
        min_height,
        position: None,
        maximized: auto_maximize,
    }
}

fn load_saved_state(db: &Database) -> Option<MainWindowState> {
    db.get_meta(WINDOW_STATE_META_KEY)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<MainWindowState>(&raw).ok())
}

fn save_state(db: &Database, state: &MainWindowState) {
    if state.width < SANE_FLOOR_W || state.height < SANE_FLOOR_H {
        return;
    }
    if let Ok(json) = serde_json::to_string(state) {
        let _ = db.set_meta(WINDOW_STATE_META_KEY, &json);
    }
}

/// Restores the main window's saved geometry (or applies a comfortable screen-fitted
/// default on first launch), then shows the window and returns the tracker to manage.
pub fn restore_main_window(app: &tauri::App, db: &Database) -> WindowTracker {
    let saved = load_saved_state(db);
    let Some(win) = app.get_webview_window("main") else {
        return WindowTracker::new(saved.unwrap_or_default());
    };

    let available = win.available_monitors().unwrap_or_default();
    let primary = win
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| win.current_monitor().ok().flatten());
    let primary_pos = primary.as_ref().map(|m| m.position());
    let monitors: Vec<MonitorBounds> = available.iter().map(MonitorBounds::from_monitor).collect();
    let primary_idx = primary_pos
        .and_then(|p| available.iter().position(|m| m.position() == p))
        .unwrap_or(0);

    let bounds = resolve_initial_bounds(saved.as_ref(), &monitors, primary_idx);

    let _ = win.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
        bounds.width,
        bounds.height,
    )));
    // Only adjust min_size on unusually small screens; leaving tauri.conf.json's
    // 720x520 intact avoids tao's set_min_inner_size re-clamping race on Windows.
    if bounds.min_width < MIN_WIDTH || bounds.min_height < MIN_HEIGHT {
        let _ = win.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize::new(
            bounds.min_width,
            bounds.min_height,
        ))));
    }

    if let Some((x, y)) = bounds.position {
        let _ = win.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(
            x, y,
        )));
    } else {
        let _ = win.center();
    }

    if bounds.maximized {
        let _ = win.maximize();
    }

    let _ = win.show();
    let _ = win.set_focus();

    WindowTracker::new(MainWindowState {
        width: bounds.width,
        height: bounds.height,
        x: bounds.position.map(|(x, _)| x),
        y: bounds.position.map(|(_, y)| y),
        maximized: bounds.maximized,
    })
}

fn capture_live_bounds(win: &WebviewWindow, tracker: &WindowTracker) {
    if win.is_minimized().unwrap_or(false) || win.is_fullscreen().unwrap_or(false) {
        return;
    }
    let maximized = win.is_maximized().unwrap_or(false);
    tracker.set_maximized(maximized);
    if maximized {
        return;
    }
    let Ok(phys_size) = win.inner_size() else {
        return;
    };
    if phys_size.width == 0 || phys_size.height == 0 {
        return;
    }
    let scale = win.scale_factor().unwrap_or(1.0).max(1.0);
    let logical = phys_size.to_logical::<f64>(scale);
    let pos = win.outer_position().ok().map(|p| (p.x, p.y));
    tracker.update_normal(logical.width, logical.height, pos);
}

/// Updates tracked main-window geometry on resize/move and persists on close.
pub fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    if window.label() != "main" {
        return;
    }
    let Some(tracker) = window.try_state::<WindowTracker>() else {
        return;
    };
    let Some(webview) = window.app_handle().get_webview_window("main") else {
        return;
    };

    match event {
        WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
            capture_live_bounds(&webview, &tracker);
        }
        WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed => {
            capture_live_bounds(&webview, &tracker);
            if let Some(db) = window.try_state::<Arc<Database>>() {
                save_state(&db, &tracker.snapshot());
            }
        }
        _ => {}
    }
}

/// Flushes the tracked main window state when the app exits (e.g. Cmd+Q on macOS).
pub fn persist_on_exit(app: &AppHandle) {
    let Some(tracker) = app.try_state::<WindowTracker>() else {
        return;
    };
    if let Some(webview) = app.get_webview_window("main") {
        capture_live_bounds(&webview, &tracker);
    }
    if let Some(db) = app.try_state::<Arc<Database>>() {
        save_state(&db, &tracker.snapshot());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_launch_uses_1280x800_on_large_display_without_maximizing() {
        let monitors = [MonitorBounds {
            work_x: 0,
            work_y: 0,
            work_w: 2560,
            work_h: 1400,
            scale: 1.0,
        }];
        let b = resolve_initial_bounds(None, &monitors, 0);
        assert_eq!(b.width, 1280.0);
        assert_eq!(b.height, 800.0);
        assert!(!b.maximized);
        assert_eq!(b.position, None);
    }

    #[test]
    fn first_launch_auto_maximizes_only_on_cramped_laptop_screens() {
        // 1366x768 at 150% scaling -> ~910x512 logical
        let monitors = [MonitorBounds {
            work_x: 0,
            work_y: 0,
            work_w: 1366,
            work_h: 720,
            scale: 1.5,
        }];
        let b = resolve_initial_bounds(None, &monitors, 0);
        assert!(b.maximized);
        assert!(b.width >= SANE_FLOOR_W);
        assert!(b.height >= SANE_FLOOR_H);
    }

    #[test]
    fn restores_saved_size_and_position_within_monitor_work_area() {
        let monitors = [MonitorBounds {
            work_x: 0,
            work_y: 0,
            work_w: 1920,
            work_h: 1032,
            scale: 1.0,
        }];
        let saved = MainWindowState {
            width: 1440.0,
            height: 900.0,
            x: Some(120),
            y: Some(60),
            maximized: false,
        };
        let b = resolve_initial_bounds(Some(&saved), &monitors, 0);
        assert_eq!(b.width, 1440.0);
        assert_eq!(b.height, 900.0);
        assert_eq!(b.position, Some((120, 60)));
        assert!(!b.maximized);
    }

    #[test]
    fn disconnected_monitor_position_recenters_while_keeping_saved_size() {
        let monitors = [MonitorBounds {
            work_x: 0,
            work_y: 0,
            work_w: 1920,
            work_h: 1032,
            scale: 1.0,
        }];
        let saved = MainWindowState {
            width: 1100.0,
            height: 750.0,
            x: Some(3000),
            y: Some(200),
            maximized: true,
        };
        let b = resolve_initial_bounds(Some(&saved), &monitors, 0);
        assert_eq!(b.width, 1100.0);
        assert_eq!(b.height, 750.0);
        assert_eq!(b.position, None);
        assert!(b.maximized);
    }

    #[test]
    fn ignores_corrupt_or_tiny_saved_dimensions() {
        let monitors = [MonitorBounds {
            work_x: 0,
            work_y: 0,
            work_w: 1920,
            work_h: 1032,
            scale: 1.0,
        }];
        let corrupt = MainWindowState {
            width: 120.0,
            height: 40.0,
            x: Some(10),
            y: Some(10),
            maximized: false,
        };
        let b = resolve_initial_bounds(Some(&corrupt), &monitors, 0);
        assert_eq!(b.width, 1280.0);
        assert_eq!(b.height, 800.0);
    }
}
