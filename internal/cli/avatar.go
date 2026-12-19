package cli

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	"image/color"
	_ "image/gif" // decoders for --avatar
	"image/jpeg"
	_ "image/png"
	"os"

	"github.com/nibblebot/localaction/internal/contract"
)

// readAvatar turns the image file at path into a person's photo (contract §3): the largest
// centred square, scaled to the contract's size, as a JPEG data URL within its maximum length.
// The CLI never prompts, so it takes the centred square the web client's crop dialog opens on.
func readAvatar(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", usageErr("--avatar: %v", err)
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return "", usageErr("--avatar: %s is not a PNG, JPEG, or GIF image", path)
	}
	spec := contract.Avatar()
	square := cropSquare(src, spec.Size)
	for quality := 85; quality >= 25; quality -= 15 {
		var buf bytes.Buffer
		if err := jpeg.Encode(&buf, square, &jpeg.Options{Quality: quality}); err != nil {
			return "", fmt.Errorf("encode avatar: %w", err)
		}
		url := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
		if len(url) <= spec.MaxLength {
			return url, nil
		}
	}
	return "", usageErr("--avatar: %s does not compress below %d characters", path, spec.MaxLength)
}

// cropSquare returns the largest centred square of src scaled to size×size by averaging the source
// pixels each output pixel covers, over a white background (JPEG has no alpha).
func cropSquare(src image.Image, size int) *image.RGBA {
	b := src.Bounds()
	side := min(b.Dx(), b.Dy())
	x0, y0 := b.Min.X+(b.Dx()-side)/2, b.Min.Y+(b.Dy()-side)/2
	out := image.NewRGBA(image.Rect(0, 0, size, size))
	for oy := range size {
		sy0, sy1 := span(oy, size, side)
		for ox := range size {
			sx0, sx1 := span(ox, size, side)
			var r, g, bl, n uint64
			for sy := sy0; sy < sy1; sy++ {
				for sx := sx0; sx < sx1; sx++ {
					cr, cg, cb, ca := src.At(x0+sx, y0+sy).RGBA()
					// Composite over white: colour channels are alpha-premultiplied.
					white := 0xffff - uint64(ca)
					r += uint64(cr) + white
					g += uint64(cg) + white
					bl += uint64(cb) + white
					n++
				}
			}
			out.SetRGBA(ox, oy, color.RGBA{
				R: uint8(r / n >> 8), G: uint8(g / n >> 8), B: uint8(bl / n >> 8), A: 0xff,
			})
		}
	}
	return out
}

// span is the range of source pixels (out of side) that output pixel i (out of size) covers; at
// least one pixel, so a source smaller than size scales up.
func span(i, size, side int) (int, int) {
	lo := i * side / size
	hi := (i + 1) * side / size
	return lo, max(hi, lo+1)
}
