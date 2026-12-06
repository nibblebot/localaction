package cli

import (
	"slices"
	"testing"
)

func TestKeyAt(t *testing.T) {
	k := func(pairs ...string) []keyed {
		var out []keyed
		for i := 0; i < len(pairs); i += 2 {
			out = append(out, keyed{pairs[i], pairs[i+1]})
		}
		return out
	}
	// The contract's reference keys (§1).
	for _, c := range []struct {
		ordered []keyed
		index   int
		want    string
	}{
		{nil, 0, "a0"},
		{k("x", "a0"), 1, "a1"},
		{k("x", "a0", "y", "a1"), 1, "a0V"},
		{k("x", "a0"), 0, "Zz"},
	} {
		got, respace := keyAt(c.ordered, c.index)
		if got != c.want || len(respace) != 0 {
			t.Errorf("keyAt(%v, %d) = %q %v, want %q", c.ordered, c.index, got, respace, c.want)
		}
	}

	// Equal keys leave no gap: neighbours are re-keyed until the new key fits strictly between
	// its neighbours, and only when needed.
	for _, c := range []struct {
		ordered []keyed
		index   int
		respace bool
	}{
		{k("a", "a0", "b", "a0"), 1, true},
		{k("a", "a0", "b", "a0", "c", "a0"), 2, true},
		{k("a", "a0", "b", "a0", "c", "a0"), 0, false},
		{k("a", "a0", "b", "a1", "c", "a1", "d", "a2"), 2, true},
		{k("a", "a0", "b", "a1", "c", "a1", "d", "a2"), 1, false},
	} {
		pos, respace := keyAt(c.ordered, c.index)
		final := slices.Clone(c.ordered)
		for _, r := range respace {
			i := slices.IndexFunc(final, func(o keyed) bool { return o.id == r.id })
			final[i].position = r.position
		}
		final = slices.Insert(final, c.index, keyed{"new", pos})
		if (c.index > 0 && final[c.index-1].position >= pos) || (c.index+1 < len(final) && pos >= final[c.index+1].position) {
			t.Errorf("keyAt(%v, %d): new key not strictly between its neighbours: %v", c.ordered, c.index, final)
		}
		if (len(respace) > 0) != c.respace {
			t.Errorf("keyAt(%v, %d): re-spaced %v, want re-spacing %v", c.ordered, c.index, respace, c.respace)
		}
	}
}
