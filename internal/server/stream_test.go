package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/nibblebot/localaction/internal/contract"
)

func TestStreamBacklogThenLive(t *testing.T) {
	e := newEnv(t)
	e.push("c", areaPut(1, "a"), areaPut(2, "b"), areaPut(3, "c"))
	s := e.openStream(1)
	hello, _ := s.nextEvent()
	if hello.name != "hello" || hello.id != "" {
		t.Fatalf("first event %+v", hello)
	}
	want := M{"server_id": e.store.ServerID(), "schema_version": float64(contract.SchemaVersion()), "cursor": float64(3)}
	if got := decode(t, hello.data); fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("hello %v", got)
	}
	for _, seq := range []string{"2", "3"} {
		ev, _ := s.nextEvent()
		data := decode(t, ev.data)
		if ev.name != "change" || ev.id != seq || fmt.Sprint(data["seq"]) != seq || data["client_id"] != "c" ||
			data["command"] == nil || data["rows"] == nil || data["created_at"] == nil {
			t.Fatalf("backlog event %+v", ev)
		}
	}
	res := e.push("c", areaPut(4, "d"))[0]
	ev, _ := s.nextEvent()
	if ev.name != "change" || ev.id != "4" {
		t.Fatalf("live event %+v", ev)
	}
	// The feed carries exactly the change the push response returned.
	if live := decode(t, ev.data); fmt.Sprint(live) != fmt.Sprint(res["change"]) {
		t.Fatalf("feed %v differs from push response %v", live, res["change"])
	}
}

func pushOne(url, clientID string, seq int, id string) error {
	body, _ := json.Marshal(M{"client_id": clientID, "schema_version": 1, "commands": []M{areaPut(seq, id)}})
	req, _ := http.NewRequest("POST", url+"/api/v1/push", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+testToken)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("push status %d", resp.StatusCode)
	}
	return nil
}

// Streams opened at assorted cursors while several clients push must each deliver every later
// change exactly once, in order.
func TestStreamHasNoGapsUnderConcurrentPushes(t *testing.T) {
	e := newEnv(t)
	const pushers, perPusher = 4, 40
	const total = pushers * perPusher
	var wg sync.WaitGroup
	errs := make(chan error, pushers)
	for p := range pushers {
		wg.Go(func() {
			for i := 1; i <= perPusher; i++ {
				if err := pushOne(e.url, "p"+strconv.Itoa(p), i, fmt.Sprintf("a%d-%d", p, i)); err != nil {
					errs <- err
					return
				}
			}
		})
	}
	type opened struct {
		s     *stream
		after int64
	}
	var streams []opened
	for k := range 8 {
		_, latest, err := e.store.LogBounds(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		after := max(latest-int64(k%3), 0)
		streams = append(streams, opened{e.openStream(after), after})
		time.Sleep(2 * time.Millisecond)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
	for i, o := range streams {
		if hello, _ := o.s.nextEvent(); hello.name != "hello" {
			t.Fatalf("stream %d first event %+v", i, hello)
		}
		for want := o.after + 1; want <= total; want++ {
			ev, ok := o.s.nextEvent()
			if !ok || ev.name != "change" || ev.id != strconv.FormatInt(want, 10) {
				t.Fatalf("stream %d from %d: got %+v (open %v), want seq %d", i, o.after, ev, ok, want)
			}
		}
	}
	// Nothing further arrives: no repeats after the last change.
	e.push("late", areaPut(1, "late"))
	for i, o := range streams {
		if ev, _ := o.s.nextEvent(); ev.id != strconv.Itoa(total+1) {
			t.Fatalf("stream %d after the burst: %+v", i, ev)
		}
	}
}

func TestStreamResets(t *testing.T) {
	e := newEnv(t)
	e.push("c", areaPut(1, "a"), areaPut(2, "b"), areaPut(3, "c"), areaPut(4, "d"))
	expectReset := func(after int64, reason string) {
		t.Helper()
		s := e.openStream(after)
		if ev, _ := s.nextEvent(); ev.name != "hello" {
			t.Fatalf("after=%d: first event %+v", after, ev)
		}
		ev, _ := s.nextEvent()
		if ev.name != "reset" || decode(t, ev.data)["reason"] != reason {
			t.Fatalf("after=%d: %+v, want reset %s", after, ev, reason)
		}
		if ev, ok := s.next(5 * time.Second); ok {
			t.Fatalf("after=%d: stream continued with %+v", after, ev)
		}
	}
	expectSeqs := func(after int64, seqs ...string) *stream {
		t.Helper()
		s := e.openStream(after)
		if ev, _ := s.nextEvent(); ev.name != "hello" {
			t.Fatalf("after=%d: first event %+v", after, ev)
		}
		for _, seq := range seqs {
			if ev, _ := s.nextEvent(); ev.name != "change" || ev.id != seq {
				t.Fatalf("after=%d: %+v, want change %s", after, ev, seq)
			}
		}
		return s
	}

	expectReset(5, "cursor_ahead")
	if err := e.store.TrimChangesBefore(context.Background(), 3); err != nil {
		t.Fatal(err)
	}
	expectReset(0, "cursor_expired")
	expectReset(1, "cursor_expired")
	expectSeqs(2, "3", "4")
	s := expectSeqs(4)
	e.push("c", areaPut(5, "e"))
	if ev, _ := s.nextEvent(); ev.id != "5" {
		t.Fatalf("live after trim: %+v", ev)
	}

	// With the whole log trimmed, only a cursor at the latest seq is still valid.
	if err := e.store.TrimChangesBefore(context.Background(), 6); err != nil {
		t.Fatal(err)
	}
	expectSeqs(5)
	expectReset(4, "cursor_expired")
	expectReset(6, "cursor_ahead")
}

func TestStreamPings(t *testing.T) {
	e := newEnv(t, withPing(20*time.Millisecond))
	s := e.openStream(0)
	if ev, _ := s.next(5 * time.Second); ev.name != "hello" {
		t.Fatalf("first event %+v", ev)
	}
	if ev, _ := s.next(5 * time.Second); ev.name != ":" || ev.data != "ping" {
		t.Fatalf("idle stream sent %+v, want a ping comment", ev)
	}
}

func TestCloseEndsStreams(t *testing.T) {
	e := newEnv(t)
	s := e.openStream(0)
	if ev, _ := s.nextEvent(); ev.name != "hello" {
		t.Fatalf("first event %+v", ev)
	}
	e.srv.Close()
	if ev, ok := s.next(5 * time.Second); ok {
		t.Fatalf("stream continued after Close: %+v", ev)
	}
}
