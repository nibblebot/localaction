package server

import "sync"

// event is one change, encoded once for every subscriber.
type event struct {
	seq  int64
	data []byte
}

type subscriber struct{ ch chan event }

// hub fans committed changes out to live feed subscribers. Publish never blocks: a subscriber
// whose buffer is full is dropped (its channel closed), and its client resumes from its cursor.
type hub struct {
	mu   sync.Mutex
	subs map[*subscriber]struct{}
	size int
}

func newHub(size int) *hub { return &hub{subs: map[*subscriber]struct{}{}, size: size} }

func (h *hub) subscribe() *subscriber {
	s := &subscriber{ch: make(chan event, h.size)}
	h.mu.Lock()
	h.subs[s] = struct{}{}
	h.mu.Unlock()
	return s
}

func (h *hub) unsubscribe(s *subscriber) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, ok := h.subs[s]; ok {
		delete(h.subs, s)
		close(s.ch)
	}
}

func (h *hub) publish(ev event) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for s := range h.subs {
		select {
		case s.ch <- ev:
		default:
			delete(h.subs, s)
			close(s.ch)
		}
	}
}
