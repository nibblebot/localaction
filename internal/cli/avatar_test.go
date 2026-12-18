package cli

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	commandpkg "github.com/nibblebot/localaction/internal/command"
	"github.com/nibblebot/localaction/internal/contract"
)

var (
	red  = color.RGBA{R: 0xff, A: 0xff}
	blue = color.RGBA{B: 0xff, A: 0xff}
)

// writePNG writes a w×h image: blue inside its centred square, red in the margins outside it.
func writePNG(t *testing.T, path string, w, h int) {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	side := min(w, h)
	x0, y0 := (w-side)/2, (h-side)/2
	for y := range h {
		for x := range w {
			c := red
			if x >= x0 && x < x0+side && y >= y0 && y < y0+side {
				c = blue
			}
			img.SetRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
}

// The photo is the centred square of the file, whatever its shape and size: no red margin may
// reach the output, which is a contract-valid JPEG of the contract's size.
func TestReadAvatarTakesTheCentredSquare(t *testing.T) {
	size := contract.Avatar().Size
	for _, dim := range [][2]int{{300, 200}, {120, 400}, {50, 50}, {1000, 999}} {
		path := filepath.Join(t.TempDir(), "photo.png")
		writePNG(t, path, dim[0], dim[1])
		url, err := readAvatar(path)
		if err != nil {
			t.Fatalf("%v: %v", dim, err)
		}
		if !commandpkg.ValidAvatar(url) {
			t.Fatalf("%v: invalid avatar %.60q", dim, url)
		}
		data, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(url, "data:image/jpeg;base64,"))
		if err != nil {
			t.Fatal(err)
		}
		img, err := jpeg.Decode(bytes.NewReader(data))
		if err != nil {
			t.Fatalf("%v: %v", dim, err)
		}
		if b := img.Bounds(); b.Dx() != size || b.Dy() != size {
			t.Fatalf("%v: %v, want %d square", dim, b, size)
		}
		for _, p := range []image.Point{{0, 0}, {size - 1, 0}, {0, size - 1}, {size - 1, size - 1}, {size / 2, size / 2}} {
			r, _, b, _ := img.At(p.X, p.Y).RGBA()
			if r>>8 > 0x40 || b>>8 < 0xc0 {
				t.Errorf("%v: pixel %v is r=%d b=%d, want blue", dim, p, r>>8, b>>8)
			}
		}
	}
}

func TestReadAvatarRejectsNonImages(t *testing.T) {
	path := filepath.Join(t.TempDir(), "notes.txt")
	if err := os.WriteFile(path, []byte("not an image"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readAvatar(path); err == nil || !strings.Contains(err.Error(), "not a PNG, JPEG, or GIF") {
		t.Fatalf("err %v", err)
	}
}
