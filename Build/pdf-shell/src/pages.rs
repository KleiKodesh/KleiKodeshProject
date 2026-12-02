//! A PDF's pages as pixels, through Windows.Data.Pdf. All of it runs on a `worker` thread.

use windows::core::Result;
use windows::Data::Pdf::{PdfDocument, PdfPage, PdfPageRenderOptions};
use windows::Graphics::Imaging::{
    BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, BitmapTransform, ColorManagementMode, ExifOrientationMode,
};
use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};
use windows::UI::Color;

/// Top-down, premultiplied BGRA, fully opaque (the page is drawn on white).
pub struct Bitmap {
    pub width: u32,
    pub height: u32,
    pub bgra: Vec<u8>,
}

pub fn open(bytes: &[u8]) -> Result<PdfDocument> {
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(bytes)?;
    writer.StoreAsync()?.get()?;
    // Detached, so dropping the writer does not close the stream the document reads.
    writer.DetachStream()?;
    stream.Seek(0)?;
    PdfDocument::LoadFromStreamAsync(&stream)?.get()
}

/// The page scaled so its longer side is `longest_side` pixels.
pub fn render_fitting(page: &PdfPage, longest_side: u32) -> Result<Bitmap> {
    let size = page.Size()?;
    let scale = longest_side as f32 / size.Width.max(size.Height).max(1.0);
    render(page, ((size.Width * scale) as u32).max(1), ((size.Height * scale) as u32).max(1))
}

/// The page `width` pixels wide, its height following the page's proportions.
pub fn render_wide(page: &PdfPage, width: u32) -> Result<Bitmap> {
    let size = page.Size()?;
    let height = (width as f32 * size.Height / size.Width.max(1.0)) as u32;
    render(page, width.max(1), height.max(1))
}

fn render(page: &PdfPage, width: u32, height: u32) -> Result<Bitmap> {
    let options = PdfPageRenderOptions::new()?;
    options.SetDestinationWidth(width)?;
    options.SetDestinationHeight(height)?;
    options.SetBackgroundColor(Color { A: 255, R: 255, G: 255, B: 255 })?;
    let encoded = InMemoryRandomAccessStream::new()?;
    page.RenderWithOptionsToStreamAsync(&encoded, &options)?.get()?;
    encoded.Seek(0)?;
    let decoder = BitmapDecoder::CreateAsync(&encoded)?.get()?;
    let pixels = decoder
        .GetPixelDataTransformedAsync(
            BitmapPixelFormat::Bgra8,
            BitmapAlphaMode::Premultiplied,
            &BitmapTransform::new()?,
            ExifOrientationMode::IgnoreExifOrientation,
            ColorManagementMode::DoNotColorManage,
        )?
        .get()?
        .DetachPixelData()?;
    Ok(Bitmap { width: decoder.PixelWidth()?, height: decoder.PixelHeight()?, bgra: pixels.to_vec() })
}
