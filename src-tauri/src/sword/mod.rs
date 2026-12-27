pub mod bible;
pub mod builtin;
pub mod conf;
pub mod crossref;
pub mod file_cache;
pub mod lexicon;
pub mod stepbible;
pub mod thayer;

pub use bible::BibleReader;
#[allow(unused_imports)]
pub use conf::{ModuleConf, ModuleType};
pub use lexicon::LexiconReader;

/// Shared low-level block/compression utilities used by both bible and lexicon readers.
pub mod block {
    use crate::types::{AppError, Result};
    use flate2::read::ZlibDecoder;
    use std::io::Read;

    pub fn decompress_zlib(data: &[u8]) -> Result<Vec<u8>> {
        let mut out = Vec::new();
        ZlibDecoder::new(data)
            .read_to_end(&mut out)
            .map_err(|e| AppError::Sword(format!("zlib decompress failed: {e}")))?;
        Ok(out)
    }

    /// `len` bytes starting at `offset`, or None when that runs past the end. Both numbers
    /// come from module files, so the end is computed without trusting them to fit.
    pub fn slice_at(data: &[u8], offset: usize, len: usize) -> Option<&[u8]> {
        data.get(offset..offset.checked_add(len)?)
    }

    /// Read a little-endian u32 from a byte slice at the given offset
    pub fn read_u32_le(data: &[u8], offset: usize) -> Option<u32> {
        slice_at(data, offset, 4).map(|b| u32::from_le_bytes(b.try_into().unwrap()))
    }

    /// Read a little-endian u16
    pub fn read_u16_le(data: &[u8], offset: usize) -> Option<u16> {
        slice_at(data, offset, 2).map(|b| u16::from_le_bytes(b.try_into().unwrap()))
    }

    /// Read a null-terminated string from data at offset
    #[allow(dead_code)]
    pub fn read_cstr(data: &[u8], offset: usize) -> Option<&str> {
        let slice = &data[offset..];
        let end = slice.iter().position(|&b| b == 0)?;
        std::str::from_utf8(&slice[..end]).ok()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_corrupt_index_reads_as_missing_not_a_crash() {
            let data = [1u8, 0, 0, 0, 9];
            assert_eq!(read_u32_le(&data, 0), Some(1));
            assert_eq!(slice_at(&data, 4, 1), Some(&[9u8][..]));
            assert_eq!(slice_at(&data, 4, 2), None);
            assert_eq!(slice_at(&data, usize::MAX, 2), None);
            assert_eq!(read_u32_le(&data, usize::MAX), None);
            assert_eq!(read_u16_le(&data, usize::MAX), None);
        }
    }
}

#[allow(dead_code)]
pub trait ModuleReader {
    fn module_id(&self) -> &str;
}
