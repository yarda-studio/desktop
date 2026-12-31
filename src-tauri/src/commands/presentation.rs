use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};

/// Persisted presentation state so the presentation window can fetch it immediately on load.
pub struct PresentationState(pub Mutex<Option<Value>>);

/// The countdown timer's latest state, kept separately from the content state so
/// a timer can run without touching what scripture, songs or slides are sending.
pub struct CountdownState(pub Mutex<Option<Value>>);

/// Bumped whenever the content or countdown state changes, so a browser output
/// can poll cheaply and only download the state when it has actually changed.
pub struct OutputVersion(pub std::sync::atomic::AtomicU64);

impl OutputVersion {
    pub fn get(&self) -> u64 {
        self.0.load(Ordering::Relaxed)
    }

    fn bump(&self) {
        self.0.fetch_add(1, Ordering::Relaxed);
    }
}

/// Whether the background clock should tick into the output windows.
pub struct ClockTicks(pub Arc<AtomicBool>);

/// When true, `"presentation"` runs invisibly at 1920x1080 for OMT/NDI capture
/// instead of opening a visible projector window on screen.
#[derive(Default)]
pub struct VirtualOutputMode(pub AtomicBool);

#[tauri::command]
pub async fn get_virtual_output_mode(
    mode: State<'_, VirtualOutputMode>,
) -> std::result::Result<bool, String> {
    Ok(mode.0.load(Ordering::Acquire))
}

#[tauri::command]
pub async fn set_virtual_output_mode(
    app: AppHandle,
    mode: State<'_, VirtualOutputMode>,
    enabled: bool,
) -> std::result::Result<(), String> {
    let prev = mode.0.swap(enabled, Ordering::SeqCst);
    if prev != enabled {
        if let Some(w) = app.get_webview_window("presentation") {
            let _ = w.close();
            let _ = app.emit("presentation-closed", ());
        }
    }
    Ok(())
}

/// Windows that mirror the live output: the congregation screen and the worship team's stage display.
const OUTPUT_WINDOWS: [&str; 2] = ["presentation", "stage"];

/// Run `script` in every open output window. eval() is used rather than events
/// because macOS throttles JS delivery in unfocused WKWebViews (see relay_presentation).
fn eval_in_output_windows(app: &AppHandle, script: &str) -> std::result::Result<(), String> {
    // A window that fails must not keep the other one from updating.
    let mut result = Ok(());
    for label in OUTPUT_WINDOWS {
        if let Some(window) = app.get_webview_window(label) {
            if let Err(e) = window.eval(script) {
                result = Err(e.to_string());
            }
        }
    }
    result
}

/// Start the thread that tells the output windows the time while a countdown
/// runs or the stage display is open. A page's own timers are throttled by macOS
/// when its window isn't focused, which would freeze a clock on the second
/// monitor; an externally driven eval() is not throttled.
pub fn spawn_clock_ticker(app: AppHandle, enabled: Arc<AtomicBool>) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(250));
        if !enabled.load(Ordering::Relaxed) {
            continue;
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let script = format!("window.__scripturaTick && window.__scripturaTick({now});");
        let _ = eval_in_output_windows(&app, &script);
    });
}

/// Relay presentation state from the main window to the presentation window.
/// Stores the latest state and pushes it via WebviewWindow::eval, which injects
/// JS directly into the target webview from the host process. This is used instead
/// of listen/emit or the window's own timers because macOS throttles JS execution
/// (including setTimeout and the event loop that would deliver a `listen` callback)
/// in WKWebViews that are not the key/focused window — eval() is driven externally
/// and isn't subject to that throttling.
#[tauri::command]
pub async fn relay_presentation(
    app: AppHandle,
    state: State<'_, PresentationState>,
    version: State<'_, OutputVersion>,
    payload: Value,
) -> std::result::Result<(), String> {
    // Persist so the window can pull it immediately on mount
    *crate::lock_unpoisoned(&state.0) = Some(payload.clone());
    version.bump();

    let json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let script = format!(
        "window.__scripturaApplyPresentation && window.__scripturaApplyPresentation({json});"
    );
    eval_in_output_windows(&app, &script)
}

/// Relay the countdown timer's state to the output windows.
#[tauri::command]
pub async fn relay_countdown(
    app: AppHandle,
    state: State<'_, CountdownState>,
    version: State<'_, OutputVersion>,
    payload: Value,
) -> std::result::Result<(), String> {
    *crate::lock_unpoisoned(&state.0) = Some(payload.clone());
    version.bump();
    let json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let script =
        format!("window.__scripturaApplyCountdown && window.__scripturaApplyCountdown({json});");
    eval_in_output_windows(&app, &script)
}

/// Called by an output window on mount to pick up a countdown that is already running.
#[tauri::command]
pub async fn get_countdown_state(
    state: State<'_, CountdownState>,
) -> std::result::Result<Option<Value>, String> {
    Ok(crate::lock_unpoisoned(&state.0).clone())
}

/// Turn the background clock on or off. The frontend enables it only while it is needed.
#[tauri::command]
pub fn set_clock_ticks(enabled: bool, ticks: State<'_, ClockTicks>) {
    ticks.0.store(enabled, Ordering::Relaxed);
}

/// Called by the presentation window on mount to get the current state without
/// waiting for the next emit (avoids race between window load and first relay call).
#[tauri::command]
pub async fn get_presentation_state(
    state: State<'_, PresentationState>,
) -> std::result::Result<Option<Value>, String> {
    Ok(crate::lock_unpoisoned(&state.0).clone())
}

#[derive(serde::Serialize)]
pub struct MonitorInfo {
    pub index: usize,
    pub name: Option<String>,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    /// Physical px per CSS px — `width`/`height` are physical, the page lays out in CSS px.
    pub scale_factor: f64,
    pub is_primary: bool,
    /// The display the operator's console window is on.
    pub is_console: bool,
}

#[tauri::command]
pub async fn list_monitors(app: AppHandle) -> std::result::Result<Vec<MonitorInfo>, String> {
    let window = app.get_webview_window("main").ok_or("no main window")?;
    let monitors = window.available_monitors().map_err(|e| e.to_string())?;
    let primary_pos = window
        .primary_monitor()
        .map_err(|e| e.to_string())?
        .map(|m| *m.position());
    let console_pos = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .map(|m| *m.position());

    Ok(monitors
        .into_iter()
        .enumerate()
        .map(|(index, m)| {
            let pos = *m.position();
            let size = *m.size();
            MonitorInfo {
                index,
                name: m.name().cloned(),
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
                scale_factor: m.scale_factor(),
                is_primary: primary_pos == Some(pos),
                is_console: console_pos == Some(pos),
            }
        })
        .collect())
}

/// The size, in CSS px, the output page last said it is laid out at. None until a new
/// output window has loaded.
#[derive(Default)]
pub struct OutputViewport(Mutex<Option<(f64, f64)>>);

/// The output page's own size when it has reported one, else the window's size over its
/// display scale. The two differ on Windows, where WebView2 also applies the page zoom and
/// the system text size.
fn output_size(reported: Option<(f64, f64)>, physical: (u32, u32), scale: f64) -> (f64, f64) {
    reported
        .filter(|(w, h)| w.is_finite() && h.is_finite() && *w > 0.0 && *h > 0.0)
        .unwrap_or((physical.0 as f64 / scale, physical.1 as f64 / scale))
}

/// The output page reports its `innerWidth` and `innerHeight`, on load and on every resize.
#[tauri::command]
pub async fn report_presentation_viewport(
    window: tauri::WebviewWindow,
    viewport: State<'_, OutputViewport>,
    width: f64,
    height: f64,
) -> std::result::Result<(), String> {
    if window.label() == "presentation" {
        *crate::lock_unpoisoned(&viewport.0) = Some((width, height));
    }
    Ok(())
}

/// The output window's real content size in CSS px (None when it isn't open),
/// so the console can size its split measurements and Main Output preview to
/// exactly what the output screen lays out against.
#[tauri::command]
pub async fn get_presentation_window_size(
    app: AppHandle,
) -> std::result::Result<Option<(f64, f64)>, String> {
    let Some(window) = app.get_webview_window("presentation") else {
        return Ok(None);
    };
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let reported = *crate::lock_unpoisoned(&app.state::<OutputViewport>().0);
    Ok(Some(output_size(
        reported,
        (size.width, size.height),
        scale,
    )))
}

/// Builder for an output or stage window. On Windows every window shares one WebView2
/// profile, which only opens for windows started with the same browser arguments, so
/// these reuse the main window's (`additionalBrowserArgs` in tauri.conf.json). Those keep
/// a covered or off-screen window drawing; otherwise its NDI/OMT feed is black or frozen.
fn output_builder<'a>(
    app: &'a AppHandle,
    label: &str,
) -> tauri::WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let builder =
        tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("index.html".into()));
    let main = app.config().app.windows.first();
    match main.and_then(|w| w.additional_browser_args.as_deref()) {
        Some(args) => builder.additional_browser_args(args),
        None => builder,
    }
}

/// How far left of the displays the invisible output sits, in physical pixels. Beyond any
/// real layout, but inside the 16-bit range Windows keeps window positions in.
#[cfg(any(target_os = "macos", target_os = "windows"))]
const OFFSCREEN_X: i32 = -20_000;

/// Keep the invisible output drawing. macOS slows a page to one tick a second and stops its
/// animation while its window is not on screen, so the window is "shown" fully transparent,
/// away from every display, and WebKit is told not to check whether it can be seen.
#[cfg(target_os = "macos")]
fn keep_invisible_output_drawing(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|wv| {
        use objc2::{msg_send, runtime::AnyObject, sel};
        use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};
        // SAFETY: Tauri runs this on the main thread with the window's own live WKWebView and NSWindow.
        unsafe {
            let webview: *mut AnyObject = wv.inner().cast();
            let check = sel!(_setWindowOcclusionDetectionEnabled:);
            let known: bool = msg_send![webview, respondsToSelector: check];
            if known {
                let _: () = msg_send![webview, _setWindowOcclusionDetectionEnabled: false];
            }
            let ns_window = &*(wv.ns_window() as *const NSWindow);
            ns_window.setAlphaValue(0.0);
            ns_window.setIgnoresMouseEvents(true);
            ns_window.setCollectionBehavior(
                NSWindowCollectionBehavior::CanJoinAllSpaces
                    | NSWindowCollectionBehavior::Stationary
                    | NSWindowCollectionBehavior::IgnoresCycle,
            );
            let _: () = msg_send![ns_window, orderBack: std::ptr::null::<AnyObject>()];
        }
    })
}

#[cfg(target_os = "windows")]
fn configure_offscreen_tool_window(window: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_APPWINDOW, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW,
    };
    if let Ok(hwnd) = window.hwnd() {
        let hwnd = HWND(hwnd.0);
        // SAFETY: `hwnd` is our own live Win32 window handle created on this thread.
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let next = (ex & !(WS_EX_APPWINDOW.0 as isize))
                | (WS_EX_TOOLWINDOW.0 as isize)
                | (WS_EX_NOACTIVATE.0 as isize);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
        }
    }
}

/// Where the full-screen output belongs, so it can be put back when its display returns.
#[derive(Clone, Debug, PartialEq)]
struct Display {
    name: Option<String>,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    /// Physical px per logical px, which everything above is measured in.
    scale: f64,
}

impl From<&tauri::Monitor> for Display {
    fn from(m: &tauri::Monitor) -> Self {
        Display {
            name: m.name().cloned(),
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
            scale: m.scale_factor(),
        }
    }
}

impl Display {
    /// This display's top-left corner. macOS reports it scaled by the display's own
    /// factor but would apply it with the window's, landing a window from a Retina
    /// laptop at half the distance to a projector, so there it is given unscaled.
    fn origin(&self) -> tauri::Position {
        let physical = tauri::PhysicalPosition::new(self.x, self.y);
        if cfg!(target_os = "macos") {
            physical.to_logical::<f64>(self.scale).into()
        } else {
            physical.into()
        }
    }

    fn extent(&self) -> tauri::Size {
        let physical = tauri::PhysicalSize::new(self.width, self.height);
        if cfg!(target_os = "macos") {
            physical.to_logical::<f64>(self.scale).into()
        } else {
            physical.into()
        }
    }
}

/// The display the full-screen output is on. None while it is closed, windowed or virtual.
#[derive(Default)]
pub struct OutputDisplay(Mutex<Option<PlacedOutput>>);

#[derive(Clone)]
struct PlacedOutput {
    display: Display,
    /// The display is unplugged and the window is hidden until it comes back.
    lost: bool,
}

/// The display to use for an output that was on `wanted`: that one, or the only
/// one with its name. An output whose display was lost also accepts the single
/// other display that turns up, since a replugged projector can get a new name.
/// `console` is the operator's own display, which is never taken.
fn find_output_display(
    wanted: &Display,
    lost: bool,
    available: &[Display],
    console: Option<&Display>,
) -> Option<Display> {
    let others: Vec<&Display> = available.iter().filter(|d| Some(*d) != console).collect();
    let same_name: Vec<&&Display> = others
        .iter()
        .filter(|d| d.name.is_some() && d.name == wanted.name)
        .collect();
    let found = same_name
        .iter()
        .find(|d| d.x == wanted.x && d.y == wanted.y)
        .or(if same_name.len() == 1 {
            same_name.first()
        } else {
            None
        })
        .map(|d| (**d).clone());
    found.or_else(|| match others.as_slice() {
        [only] if lost => Some((*only).clone()),
        _ => None,
    })
}

/// Cover `display` completely with the output window.
fn cover_display(window: &tauri::WebviewWindow, display: &Display) -> tauri::Result<()> {
    // Windows and Linux: leave full screen first, or the window cannot change display.
    #[cfg(not(target_os = "macos"))]
    if window.is_fullscreen().unwrap_or(false) {
        window.set_fullscreen(false)?;
    }
    window.set_position(display.origin())?;
    window.set_size(display.extent())?;
    #[cfg(not(target_os = "macos"))]
    window.set_fullscreen(true)?;
    // macOS full screen can black out the operator's display (when displays share
    // one Space), so there the window simply sits above the menu bar and Dock.
    #[cfg(target_os = "macos")]
    {
        let w = window.clone();
        window.run_on_main_thread(move || {
            if let Ok(ptr) = w.ns_window() {
                // One above NSStatusWindowLevel, which is itself above the menu bar.
                const ABOVE_MENU_BAR: isize = 26;
                // SAFETY: Tauri hands out the window's own NSWindow, valid while `w` is open, on the main thread.
                let ns_window = unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
                ns_window.setLevel(ABOVE_MENU_BAR);
            }
        })?;
    }
    Ok(())
}

/// Watch for the output's display being unplugged. The system would move the
/// full-screen window onto the operator's display and bury the console, so it is
/// hidden instead, and put back when the display returns.
pub fn spawn_display_watcher(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(1));
        let state = app.state::<OutputDisplay>();
        let Some(placed) = crate::lock_unpoisoned(&state.0).clone() else {
            continue;
        };
        let (Some(output), Some(main)) = (
            app.get_webview_window("presentation"),
            app.get_webview_window("main"),
        ) else {
            continue;
        };
        let Ok(monitors) = main.available_monitors() else {
            continue;
        };
        let available: Vec<Display> = monitors.iter().map(Display::from).collect();
        let console = main
            .current_monitor()
            .ok()
            .flatten()
            .map(|m| Display::from(&m));
        let found = find_output_display(&placed.display, placed.lost, &available, console.as_ref());

        let next = match found {
            Some(display) if placed.lost || display != placed.display => {
                if cover_display(&output, &display).is_err() || output.show().is_err() {
                    continue; // try again on the next pass
                }
                PlacedOutput {
                    display,
                    lost: false,
                }
            }
            // The operator dragged the console onto the output's display: that is not a lost display.
            None if !placed.lost && !available.contains(&placed.display) => {
                let _ = output.hide();
                PlacedOutput {
                    lost: true,
                    ..placed.clone()
                }
            }
            _ => continue,
        };
        // Closed or moved by the operator while this pass ran: their choice stands.
        let mut current = crate::lock_unpoisoned(&state.0);
        if current.as_ref().map(|c| &c.display) != Some(&placed.display) {
            continue;
        }
        if next.lost != placed.lost {
            let _ = app.emit("presentation-display", !next.lost);
        }
        *current = Some(next);
    });
}

fn build_output_window(
    app: &AppHandle,
    fullscreen: bool,
) -> std::result::Result<tauri::WebviewWindow, String> {
    let window = output_builder(app, "presentation")
        .title("Yarda Live")
        .inner_size(1024.0, 640.0)
        .background_color(tauri::window::Color(0, 0, 0, 255))
        .decorations(!fullscreen)
        .shadow(!fullscreen)
        // Taking the focus would send the operator's next key presses to the output.
        .focused(false)
        .visible_on_all_workspaces(fullscreen)
        .initialization_script("window.__SCRIPTURA_PRESENTATION__ = true;")
        .build()
        .map_err(|e| e.to_string())?;

    // The operator can also close a windowed output with its own close button.
    let app_for_close = app.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { .. } = event {
            *crate::lock_unpoisoned(&app_for_close.state::<OutputDisplay>().0) = None;
            let _ = app_for_close.emit("presentation-closed", ());
        }
    });
    Ok(window)
}

/// Close the output window, if there is one, and wait until its label is free again.
async fn remove_output_window(app: &AppHandle) -> std::result::Result<(), String> {
    *crate::lock_unpoisoned(&app.state::<OutputDisplay>().0) = None;
    let Some(window) = app.get_webview_window("presentation") else {
        return Ok(());
    };
    // destroy() rather than close(): the output is being replaced, not stopped.
    window.destroy().map_err(|e| e.to_string())?;
    for _ in 0..100 {
        if app.get_webview_window("presentation").is_none() {
            return Ok(());
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    Err("the previous output window did not close".into())
}

#[tauri::command]
pub async fn open_presentation_window(
    app: AppHandle,
    mode: State<'_, VirtualOutputMode>,
    monitor_index: Option<usize>,
    fullscreen: bool,
) -> std::result::Result<(), String> {
    let invisible = mode.0.load(Ordering::Acquire);

    if invisible && app.get_webview_window("presentation").is_some() {
        return Ok(());
    }

    // A new window reports its own size once it has loaded.
    *crate::lock_unpoisoned(&app.state::<OutputViewport>().0) = None;

    if invisible {
        let builder = output_builder(&app, "presentation")
            .title("Yarda Live")
            .decorations(false)
            // A shadow would take a few pixels off the 1920x1080 picture on Windows.
            .shadow(false)
            .focused(false)
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
            .inner_size(1920.0, 1080.0)
            .initialization_script("window.__SCRIPTURA_PRESENTATION__ = true;");

        #[cfg(target_os = "macos")]
        let builder = builder.visible(false);
        #[cfg(target_os = "windows")]
        let builder = builder.skip_taskbar(true).visible(false);

        let window = builder.build().map_err(|e| e.to_string())?;
        #[cfg(target_os = "windows")]
        {
            configure_offscreen_tool_window(&window);
            window
                .set_position(tauri::PhysicalPosition::new(OFFSCREEN_X, 0))
                .and_then(|_| window.set_size(tauri::PhysicalSize::new(1920u32, 1080u32)))
                .and_then(|_| window.show())
                .map_err(|e| e.to_string())?;
        }
        #[cfg(target_os = "macos")]
        window
            .set_position(tauri::PhysicalPosition::new(OFFSCREEN_X, 0))
            .and_then(|_| keep_invisible_output_drawing(&window))
            .map_err(|e| e.to_string())?;

        let app_for_close = app.clone();
        window.on_window_event(move |event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let _ = app_for_close.emit("presentation-closed", ());
            }
        });
        return Ok(());
    }

    // Already open: this is a move to another display or another window style.
    remove_output_window(&app).await?;
    *crate::lock_unpoisoned(&app.state::<OutputViewport>().0) = None;

    let monitor = monitor_index.and_then(|idx| {
        app.get_webview_window("main")
            .and_then(|w| w.available_monitors().ok())
            .and_then(|monitors| monitors.into_iter().nth(idx))
    });
    if monitor_index.is_some() && monitor.is_none() {
        return Err("that display is no longer connected".into());
    }

    match monitor {
        Some(monitor) if fullscreen => {
            let display = Display::from(&monitor);
            let window = build_output_window(&app, true)?;
            if let Err(e) = cover_display(&window, &display) {
                let _ = window.destroy();
                return Err(e.to_string());
            }
            *crate::lock_unpoisoned(&app.state::<OutputDisplay>().0) = Some(PlacedOutput {
                display,
                lost: false,
            });
        }
        // An ordinary decorated window. Capture tools such as OBS's Window Capture
        // often cannot see a borderless full-screen window on Windows, so this stays
        // available, and it is what a single-display computer gets.
        monitor => {
            let window = build_output_window(&app, false)?;
            if let Some(monitor) = monitor {
                let _ = window.set_position(Display::from(&monitor).origin());
                // The window manager needs a moment to finish the move, or it can
                // maximize onto the display the window was on before.
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
            let _ = window.maximize();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn close_presentation_window(app: AppHandle) -> std::result::Result<(), String> {
    if let Some(w) = app.get_webview_window("presentation") {
        w.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Open the stage display (what the worship team sees) on a chosen monitor.
#[tauri::command]
pub async fn open_stage_window(
    app: AppHandle,
    monitor_index: Option<usize>,
) -> std::result::Result<(), String> {
    if let Some(w) = app.get_webview_window("stage") {
        let _ = w.set_focus();
        return Ok(());
    }

    let target_monitor = monitor_index.and_then(|idx| {
        app.get_webview_window("main")
            .and_then(|w| w.available_monitors().ok())
            .and_then(|monitors| monitors.into_iter().nth(idx))
    });

    let window = output_builder(&app, "stage")
        .title("Yarda Stage")
        .inner_size(1024.0, 640.0)
        .initialization_script("window.__SCRIPTURA_STAGE__ = true;")
        .build()
        .map_err(|e| e.to_string())?;

    if let Some(monitor) = target_monitor {
        let _ = window.set_position(Display::from(&monitor).origin());
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let _ = window.maximize();

    // The native close button ends up here too, so the main window's idea of
    // whether the stage display is open never goes stale.
    let app_for_close = app.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { .. } = event {
            let _ = app_for_close.emit("stage-closed", ());
        }
    });

    Ok(())
}

#[tauri::command]
pub async fn close_stage_window(app: AppHandle) -> std::result::Result<(), String> {
    if let Some(w) = app.get_webview_window("stage") {
        w.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Holds the request that keeps the computer and its displays awake.
#[derive(Default)]
pub struct KeepAwake(Mutex<Option<awake::Guard>>);

/// Keep the computer and its displays from sleeping while the output is in use.
#[tauri::command]
pub fn set_keep_awake(enabled: bool, state: State<'_, KeepAwake>) -> Result<(), String> {
    let mut guard = crate::lock_unpoisoned(&state.0);
    if !enabled {
        *guard = None;
    } else if guard.is_none() {
        *guard = Some(awake::Guard::new()?);
    }
    Ok(())
}

/// Sleep prevention that lasts as long as the `Guard` does.
mod awake {
    /// macOS: the system's own `caffeinate`, tied to this process so it cannot outlive the app.
    #[cfg(target_os = "macos")]
    pub struct Guard(std::process::Child);

    #[cfg(target_os = "macos")]
    impl Guard {
        pub fn new() -> Result<Self, String> {
            std::process::Command::new("/usr/bin/caffeinate")
                .args(["-d", "-i", "-w", &std::process::id().to_string()])
                .spawn()
                .map(Guard)
                .map_err(|e| e.to_string())
        }
    }

    #[cfg(target_os = "macos")]
    impl Drop for Guard {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    /// Windows: the request belongs to the thread that made it, so one thread holds it until told to stop.
    #[cfg(target_os = "windows")]
    pub struct Guard(#[allow(dead_code)] std::sync::mpsc::Sender<()>);

    #[cfg(target_os = "windows")]
    impl Guard {
        pub fn new() -> Result<Self, String> {
            use windows::Win32::System::Power::{
                SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
            };
            let (stop, stopped) = std::sync::mpsc::channel::<()>();
            std::thread::Builder::new()
                .name("keep-awake".into())
                .spawn(move || {
                    // SAFETY: a plain system call with constant flags.
                    unsafe {
                        SetThreadExecutionState(
                            ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED,
                        );
                    }
                    // Returns when the guard, and with it the sender, is dropped.
                    let _ = stopped.recv();
                    // SAFETY: as above.
                    unsafe {
                        SetThreadExecutionState(ES_CONTINUOUS);
                    }
                })
                .map_err(|e| e.to_string())?;
            Ok(Guard(stop))
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    pub struct Guard;

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    impl Guard {
        pub fn new() -> Result<Self, String> {
            Err("keeping the computer awake is not supported on this system".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{find_output_display, output_size, Display};

    #[test]
    fn the_output_pages_own_size_wins_over_the_windows() {
        // A 1920x1080 window whose page is enlarged 125% has room for a 1536x864 layout.
        let page = Some((1536.0, 864.0));
        assert_eq!(output_size(page, (1920, 1080), 1.0), (1536.0, 864.0));
        assert_eq!(output_size(None, (1920, 1080), 1.5), (1280.0, 720.0));
        let hidden = Some((0.0, 0.0));
        assert_eq!(output_size(hidden, (1920, 1080), 1.0), (1920.0, 1080.0));
    }

    fn display(name: &str, x: i32) -> Display {
        Display {
            name: Some(name.into()),
            x,
            y: 0,
            width: 1920,
            height: 1080,
            scale: 1.0,
        }
    }

    /// A 2x display starting 1512 points to the right.
    #[cfg(target_os = "macos")]
    #[test]
    fn placement_uses_the_displays_own_scale() {
        let retina = Display {
            x: 3024,
            width: 3840,
            height: 2160,
            scale: 2.0,
            ..display("Projector", 0)
        };
        assert_eq!(
            retina.origin(),
            tauri::LogicalPosition::new(1512.0, 0.0).into()
        );
        assert_eq!(
            retina.extent(),
            tauri::LogicalSize::new(1920.0, 1080.0).into()
        );
    }

    #[test]
    fn a_connected_display_is_found_even_after_it_moves() {
        let laptop = display("Laptop", 0);
        let moved = display("Projector", -1920);
        let found = find_output_display(
            &display("Projector", 1920),
            false,
            &[laptop.clone(), moved.clone()],
            Some(&laptop),
        );
        assert_eq!(found, Some(moved));
    }

    #[test]
    fn an_unplugged_display_never_falls_back_to_the_console() {
        let laptop = display("Laptop", 0);
        for lost in [false, true] {
            let found = find_output_display(
                &display("Projector", 1920),
                lost,
                std::slice::from_ref(&laptop),
                Some(&laptop),
            );
            assert_eq!(found, None);
        }
    }

    #[test]
    fn a_replugged_projector_is_accepted_under_a_new_name() {
        let laptop = display("Laptop", 0);
        let renamed = display("DISPLAY3", 1920);
        let all = [laptop.clone(), renamed.clone()];
        let wanted = display("DISPLAY2", 1920);
        assert_eq!(
            find_output_display(&wanted, true, &all, Some(&laptop)),
            Some(renamed)
        );
        // While nothing has been lost, another display is not taken over.
        assert_eq!(
            find_output_display(&wanted, false, &all, Some(&laptop)),
            None
        );
    }

    #[test]
    fn two_displays_with_one_name_are_told_apart_by_position() {
        let laptop = display("Laptop", 0);
        let left = display("Projector", -1920);
        let right = display("Projector", 1920);
        let all = [laptop.clone(), left, right.clone()];
        assert_eq!(
            find_output_display(&right, false, &all, Some(&laptop)),
            Some(right)
        );
    }
}
