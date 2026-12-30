//! Grabbing a picture of the output window to send over NDI.
//!
//! Supported on macOS (CoreGraphics window imaging) and Windows (Win32
//! `PrintWindow` with `PW_RENDERFULLCONTENT`). Other systems report
//! unsupported cleanly without affecting the rest of the app.

use crate::types::{AppError, Result};

/// One picture of the window: 8-bit blue-green-red-alpha, `width * 4` bytes a row.
pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub bgra: Vec<u8>,
}

/// Copy rows that may be padded (`stride` bytes apart) into tight rows of
/// `width * 4` bytes, which is what the sender wants.
#[cfg(any(target_os = "macos", test))]
pub fn tighten(width: usize, height: usize, stride: usize, data: &[u8]) -> Result<Vec<u8>> {
    let row = width * 4;
    if width == 0 || height == 0 || stride < row {
        return Err(AppError::Other(
            "The window picture has an odd shape.".into(),
        ));
    }
    // The last row need not be padded.
    if data.len() < stride * (height - 1) + row {
        return Err(AppError::Other("The window picture is incomplete.".into()));
    }
    if stride == row {
        return Ok(data[..row * height].to_vec());
    }
    let mut out = Vec::with_capacity(row * height);
    for y in 0..height {
        let start = y * stride;
        out.extend_from_slice(&data[start..start + row]);
    }
    Ok(out)
}

/// A picture of the window with this window number (`NSWindow.windowNumber`).
#[cfg(target_os = "macos")]
pub fn capture_window(window_number: u32) -> Result<Frame> {
    use core_graphics::display::{CGPoint, CGRect, CGSize};
    use core_graphics::window::{
        create_image, kCGWindowImageBoundsIgnoreFraming, kCGWindowImageNominalResolution,
        kCGWindowListOptionIncludingWindow,
    };

    // An infinite rectangle means "the window's own bounds".
    let bounds = CGRect::new(
        &CGPoint::new(f64::INFINITY, f64::INFINITY),
        &CGSize::new(0.0, 0.0),
    );
    // Nominal resolution: the window's size in points, not doubled on a Retina screen.
    let image = create_image(
        bounds,
        kCGWindowListOptionIncludingWindow,
        window_number,
        kCGWindowImageBoundsIgnoreFraming | kCGWindowImageNominalResolution,
    )
    .ok_or_else(|| {
        AppError::Other("The presentation window can't be captured right now.".into())
    })?;

    if image.bits_per_pixel() != 32 {
        return Err(AppError::Other(
            "The presentation window has a picture format NDI output doesn't support.".into(),
        ));
    }
    let (width, height) = (image.width(), image.height());
    let data = image.data();
    let bgra = tighten(width, height, image.bytes_per_row(), data.bytes())?;
    Ok(Frame {
        width: width as u32,
        height: height as u32,
        bgra,
    })
}

/// Convert a `CGImageRef` returned by AppKit/WebKit into a tight BGRA `Frame`
/// scaled cleanly to `target_width` (e.g. 1920px wide regardless of Retina backing scale).
#[cfg(target_os = "macos")]
fn cg_image_ptr_to_frame(cg_ptr: *const std::ffi::c_void, target_width: usize) -> Result<Frame> {
    use core_graphics::base::{kCGBitmapByteOrder32Little, kCGImageAlphaPremultipliedFirst};
    use core_graphics::geometry::{CGPoint, CGRect, CGSize};
    use std::ffi::c_void;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGImageGetWidth(image: *const c_void) -> usize;
        fn CGImageGetHeight(image: *const c_void) -> usize;
        fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
        fn CGColorSpaceRelease(space: *mut c_void);
        fn CGBitmapContextCreate(
            data: *mut c_void,
            width: usize,
            height: usize,
            bits_per_component: usize,
            bytes_per_row: usize,
            space: *const c_void,
            bitmap_info: u32,
        ) -> *mut c_void;
        fn CGContextDrawImage(ctx: *mut c_void, rect: CGRect, image: *const c_void);
        fn CGContextRelease(ctx: *mut c_void);
    }

    if cg_ptr.is_null() {
        return Err(AppError::Other(
            "Could not capture the hidden presentation snapshot.".into(),
        ));
    }

    // SAFETY: `cg_ptr` is a valid `CGImageRef` for the duration of this synchronous call.
    unsafe {
        let src_w = CGImageGetWidth(cg_ptr);
        let src_h = CGImageGetHeight(cg_ptr);
        if src_w == 0 || src_h == 0 {
            return Err(AppError::Other(
                "The hidden presentation view has no visible area yet.".into(),
            ));
        }

        let out_w = target_width.max(1);
        let out_h = ((out_w as f64) * (src_h as f64) / (src_w as f64))
            .round()
            .max(1.0) as usize;
        let stride = out_w
            .checked_mul(4)
            .ok_or_else(|| AppError::Other("Snapshot frame is too wide.".into()))?;
        let byte_len = stride
            .checked_mul(out_h)
            .ok_or_else(|| AppError::Other("Snapshot frame is too large.".into()))?;

        let mut bgra = vec![0u8; byte_len];
        for px in bgra.as_chunks_mut::<4>().0 {
            px[3] = 255;
        }

        let cs = CGColorSpaceCreateDeviceRGB();
        if cs.is_null() {
            return Err(AppError::Other("Could not prepare RGB color space.".into()));
        }
        let ctx = CGBitmapContextCreate(
            bgra.as_mut_ptr().cast(),
            out_w,
            out_h,
            8,
            stride,
            cs,
            kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst,
        );
        if ctx.is_null() {
            CGColorSpaceRelease(cs);
            return Err(AppError::Other(
                "Could not prepare bitmap context for hidden capture.".into(),
            ));
        }
        CGContextDrawImage(
            ctx,
            CGRect::new(
                &CGPoint::new(0.0, 0.0),
                &CGSize::new(out_w as f64, out_h as f64),
            ),
            cg_ptr,
        );
        CGContextRelease(ctx);
        CGColorSpaceRelease(cs);

        Ok(Frame {
            width: out_w as u32,
            height: out_h as u32,
            bgra,
        })
    }
}

/// Request an off-screen snapshot from a hidden `WKWebView` on the main thread
/// and send the resulting 1920px-wide BGRA `Frame` to `done`.
///
/// # Safety
/// Must be invoked on the macOS main thread with a live `*mut WKWebView` pointer.
#[cfg(target_os = "macos")]
pub unsafe fn snapshot_wk_webview(
    wk_ptr: *mut std::ffi::c_void,
    done: std::sync::mpsc::SyncSender<Result<Frame>>,
) {
    use block2::RcBlock;
    use objc2::{class, msg_send, runtime::AnyObject};
    use std::ffi::c_void;

    if wk_ptr.is_null() {
        let _ = done.try_send(Err(AppError::Other(
            "The presentation webview isn't ready yet.".into(),
        )));
        return;
    }

    let wk: *mut AnyObject = wk_ptr.cast();
    let cfg: *mut AnyObject = msg_send![class!(WKSnapshotConfiguration), new];
    if cfg.is_null() {
        let _ = done.try_send(Err(AppError::Other(
            "Could not create snapshot configuration.".into(),
        )));
        return;
    }
    let ns_width: *mut AnyObject = msg_send![class!(NSNumber), numberWithDouble: 1920.0f64];
    let _: () = msg_send![cfg, setSnapshotWidth: ns_width];

    let block = RcBlock::new(move |image: *mut AnyObject, error: *mut AnyObject| {
        let res = if !error.is_null() || image.is_null() {
            Err(AppError::Other(
                "The hidden presentation view can't be captured right now.".into(),
            ))
        } else {
            let cg_ptr: *const c_void = msg_send![
                image,
                CGImageForProposedRect: std::ptr::null_mut::<c_void>(),
                context: std::ptr::null_mut::<c_void>(),
                hints: std::ptr::null_mut::<c_void>()
            ];
            cg_image_ptr_to_frame(cg_ptr, 1920)
        };
        let _ = done.try_send(res);
    });

    let _: () = msg_send![wk, takeSnapshotWithConfiguration: cfg, completionHandler: &*block];
    let _: () = msg_send![cfg, release];
}

/// A picture of the window with this Win32 `HWND` value (client area, BGRA).
#[cfg(target_os = "windows")]
pub fn capture_window(hwnd_raw: isize) -> Result<Frame> {
    use std::ffi::c_void;
    use std::mem::size_of;
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
        ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP,
        HDC, HGDIOBJ,
    };
    use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS, PW_CLIENTONLY};
    use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, IsIconic, PW_RENDERFULLCONTENT};

    struct ScreenDcGuard(HDC);
    impl Drop for ScreenDcGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                // SAFETY: `self.0` came from `GetDC(None)` and is released once here.
                unsafe {
                    let _ = ReleaseDC(None, self.0);
                }
            }
        }
    }

    struct MemDcGuard(HDC);
    impl Drop for MemDcGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                // SAFETY: `self.0` was created by `CreateCompatibleDC` and is deleted once here.
                unsafe {
                    let _ = DeleteDC(self.0);
                }
            }
        }
    }

    struct BitmapGuard(HBITMAP);
    impl Drop for BitmapGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                // SAFETY: `self.0` was deselected before drop and created by `CreateCompatibleBitmap`.
                unsafe {
                    let _ = DeleteObject(self.0.into());
                }
            }
        }
    }

    struct SelectGuard {
        dc: HDC,
        prev: HGDIOBJ,
    }
    impl Drop for SelectGuard {
        fn drop(&mut self) {
            if !self.dc.is_invalid() && !self.prev.is_invalid() {
                // SAFETY: restores the original GDI object before deleting the bitmap or DC.
                unsafe {
                    let _ = SelectObject(self.dc, self.prev);
                }
            }
        }
    }

    if hwnd_raw == 0 {
        return Err(AppError::Other(
            "The presentation window isn't ready to be captured.".into(),
        ));
    }

    let hwnd = HWND(hwnd_raw as *mut c_void);

    // SAFETY: `hwnd` is a live window handle queried from Tauri; all GDI handles are RAII-guarded.
    unsafe {
        if IsIconic(hwnd).as_bool() {
            return Err(AppError::Other(
                "The presentation window is minimised. Restore it so NDI can capture it.".into(),
            ));
        }

        let mut rect = RECT::default();
        GetClientRect(hwnd, &mut rect).map_err(|_| {
            AppError::Other("The presentation window can't be captured right now.".into())
        })?;

        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        if width <= 0 || height <= 0 {
            return Err(AppError::Other(
                "The presentation window has no visible area to capture.".into(),
            ));
        }

        let u_width = width as u32;
        let u_height = height as u32;
        let byte_len = (u_width as usize)
            .checked_mul(u_height as usize)
            .and_then(|px| px.checked_mul(4))
            .ok_or_else(|| {
                AppError::Other("The presentation window picture is too large.".into())
            })?;

        let screen_dc = ScreenDcGuard(GetDC(None));
        if screen_dc.0.is_invalid() {
            return Err(AppError::Other(
                "Windows could not prepare a screen surface for NDI capture.".into(),
            ));
        }

        let mem_dc = MemDcGuard(CreateCompatibleDC(Some(screen_dc.0)));
        if mem_dc.0.is_invalid() {
            return Err(AppError::Other(
                "Windows could not create a memory surface for NDI capture.".into(),
            ));
        }

        let bitmap = BitmapGuard(CreateCompatibleBitmap(screen_dc.0, width, height));
        if bitmap.0.is_invalid() {
            return Err(AppError::Other(
                "Windows could not allocate a bitmap for NDI capture.".into(),
            ));
        }

        let prev_obj = SelectObject(mem_dc.0, bitmap.0.into());
        let _select_guard = SelectGuard {
            dc: mem_dc.0,
            prev: prev_obj,
        };

        // `PW_RENDERFULLCONTENT` captures hardware-accelerated WebView2/DWM surfaces.
        let flags = PRINT_WINDOW_FLAGS(PW_CLIENTONLY.0 | PW_RENDERFULLCONTENT);
        if !PrintWindow(hwnd, mem_dc.0, flags).as_bool() {
            return Err(AppError::Other(
                "The presentation window can't be captured right now.".into(),
            ));
        }

        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                // Negative height requests a top-down BGRA bitmap matching NDI's row order.
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut bgra = vec![0u8; byte_len];
        let lines = GetDIBits(
            mem_dc.0,
            bitmap.0,
            0,
            u_height,
            Some(bgra.as_mut_ptr().cast()),
            &mut bmi,
            DIB_RGB_COLORS,
        );
        if lines == 0 {
            return Err(AppError::Other(
                "Windows could not read pixels from the presentation window.".into(),
            ));
        }
        // GDI leaves the alpha byte undefined, and NDI receivers would show 0 as see-through.
        for px in bgra.as_chunks_mut::<4>().0 {
            px[3] = 255;
        }

        Ok(Frame {
            width: u_width,
            height: u_height,
            bgra,
        })
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn capture_window(_window_id: u32) -> Result<Frame> {
    Err(AppError::Other(
        "NDI output isn't available on this operating system yet.".into(),
    ))
}

/// Whether this build can capture the output window at all.
pub const SUPPORTED: bool = cfg!(any(target_os = "macos", target_os = "windows"));

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn padded_rows_become_tight_rows() {
        // 2 pixels wide, 3 rows, rows 12 bytes apart (8 of pixels + 4 of padding).
        let mut data = Vec::new();
        for y in 0..3u8 {
            data.extend((0..8).map(|x| y * 10 + x));
            data.extend([99; 4]);
        }
        let tight = tighten(2, 3, 12, &data).unwrap();
        assert_eq!(tight.len(), 24);
        assert_eq!(&tight[0..8], &[0, 1, 2, 3, 4, 5, 6, 7]);
        assert_eq!(&tight[8..16], &[10, 11, 12, 13, 14, 15, 16, 17]);
        assert!(!tight.contains(&99), "the padding is dropped");
    }

    #[test]
    fn rows_without_padding_are_taken_as_they_are() {
        let data: Vec<u8> = (0..16).collect();
        assert_eq!(tighten(2, 2, 8, &data).unwrap(), data);
    }

    #[test]
    fn the_last_row_does_not_need_its_padding() {
        let mut data = vec![1u8; 12 + 8];
        data[12..].fill(2);
        let tight = tighten(2, 2, 12, &data).unwrap();
        assert_eq!(&tight[8..], &[2; 8]);
    }

    #[test]
    fn a_picture_that_does_not_add_up_is_refused() {
        assert!(tighten(0, 5, 0, &[]).is_err());
        assert!(
            tighten(4, 4, 8, &[0; 100]).is_err(),
            "stride shorter than a row"
        );
        assert!(tighten(4, 4, 16, &[0; 20]).is_err(), "too little data");
    }
}
