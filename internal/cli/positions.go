package cli

import "roci.dev/fracdex"

// keyed is a sibling's id and position.
type keyed struct{ id, position string }

func keysOf(rows []row) []keyed {
	out := make([]keyed, len(rows))
	for i, r := range rows {
		out[i] = keyed{str(r, "id"), str(r, "position")}
	}
	return out
}

// keyAt returns the key for a row inserted at index of ordered (sibling order, the row itself left
// out), plus new keys for neighbours that must move to make room. As in the web client's action
// layer, when the neighbours leave no gap (equal keys) or a key cannot bound KeyBetween, the window
// around the gap widens one sibling per side until it can be re-keyed in order; only siblings
// whose key changes are returned.
func keyAt(ordered []keyed, index int) (string, []keyed) {
	lo, hi := index, index
	for {
		var a, b string
		if lo > 0 {
			a = ordered[lo-1].position
		}
		if hi < len(ordered) {
			b = ordered[hi].position
		}
		// With lo = 0 and hi = len(ordered) both bounds are open, which always yields keys.
		if keys, ok := keysBetween(a, b, hi-lo+1); ok {
			var position string
			var respace []keyed
			window := append(append(append([]keyed{}, ordered[lo:index]...), keyed{}), ordered[index:hi]...)
			for k, key := range keys {
				switch r := window[k]; {
				case r.id == "":
					position = key
				case r.position != key:
					respace = append(respace, keyed{r.id, key})
				}
			}
			return position, respace
		}
		lo, hi = max(0, lo-1), min(len(ordered), hi+1)
	}
}

func keysBetween(a, b string, n int) ([]string, bool) {
	if a != "" && b != "" && a >= b {
		return nil, false
	}
	keys, err := fracdex.NKeysBetween(a, b, uint(n))
	return keys, err == nil
}
