package cli

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/nibblebot/localaction/internal/apiclient"
	"github.com/nibblebot/localaction/internal/contract"
)

// maxBatch is how many commands the CLI pushes per request (contract §5: clients send at most 100).
const maxBatch = 100

// planned is one command of a write invocation. cmd holds everything the arguments determine;
// fill, when set, completes the fields computed from current state (positions, inferred
// placements) and may return further commands (re-spacing moves) to send right after it.
type planned struct {
	cmd map[string]any
	// derived names the fields that come from current state rather than from the arguments:
	// top-level keys or "values.<column>". A keyed retry ignores their values when it compares
	// the invocation with the commands already logged.
	derived []string
	fill    func(cmd map[string]any) ([]map[string]any, error)
	// extends is set when fill may return further commands.
	extends bool
	// subject is the row the command addresses, as the snapshot had it; it names the row in
	// human output when the command writes nothing.
	subject row
}

// errNoChange from fill drops the command: the row is already where the arguments put it.
var errNoChange = errors.New("no change")

func putCmd(table, id string, values map[string]any) map[string]any {
	return map[string]any{"op": "put", "table": table, "id": id, "values": values}
}

func patchCmd(t target, values map[string]any) map[string]any {
	return map[string]any{"op": "patch", "table": t.table, "id": t.id, "values": values}
}

// itemMoves returns moves of items to new keys within one placement.
func itemMoves(at placement, keys []keyed) []map[string]any {
	parent, area := at.values()
	out := make([]map[string]any, len(keys))
	for i, k := range keys {
		out[i] = map[string]any{"op": "move", "table": "items", "id": k.id, "parent_id": parent,
			"area_id": area, "position": k.position}
	}
	return out
}

// flatMoves returns moves of areas or views to new keys.
func flatMoves(table string, keys []keyed) []map[string]any {
	out := make([]map[string]any, len(keys))
	for i, k := range keys {
		out[i] = map[string]any{"op": "move", "table": table, "id": k.id, "position": k.position}
	}
	return out
}

// keyed reports whether the invocation has an idempotency key.
func (c *call) keyed() bool { return c.p.has("idempotency-key") }

// clientID is the push identity: per invocation without a key, derived from the key with one.
func (c *call) clientID() (string, error) {
	if !c.keyed() {
		return "cli:" + newUUID(), nil
	}
	k := c.p.get("idempotency-key")
	if n := utf8.RuneCountInString(k); n == 0 || n > 192 {
		return "", usageErr("--idempotency-key must be 1-192 characters")
	}
	return "cli:key:" + k, nil
}

// newID returns the id for a row the command with client_seq seq creates: random, or derived
// from the idempotency key so a retry creates the same row.
func (c *call) newID(seq int) string {
	if !c.keyed() {
		return newUUID()
	}
	sum := sha256.Sum256([]byte(c.p.get("idempotency-key") + ":" + strconv.Itoa(seq)))
	return formatUUID(sum[:16])
}

func newUUID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	b[6] = b[6]&0x0f | 0x40 // version 4
	b[8] = b[8]&0x3f | 0x80 // RFC 9562 variant
	return formatUUID(b[:])
}

func formatUUID(b []byte) string {
	h := hex.EncodeToString(b)
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32]
}

// outcome is what happened to one command.
type outcome struct {
	cmd     map[string]any
	subject row
	skipped bool // nothing to send: already in place
	reject  *apiclient.Reject
	result  writeResult
}

// writeResult is one entry of a write's JSON output (contract §12).
type writeResult struct {
	ID        string `json:"id"`
	Seq       int64  `json:"seq"`
	Duplicate bool   `json:"duplicate"`
	// Row is the after-image the command wrote; null when it wrote nothing (a no-op).
	Row       row   `json:"row"`
	Conflicts []row `json:"conflicts"`
}

func resultOf(cmd map[string]any, seq int64, duplicate bool, ch *apiclient.Change) writeResult {
	res := writeResult{ID: cmd["id"].(string), Seq: seq, Duplicate: duplicate, Conflicts: []row{}}
	if ch == nil {
		return res
	}
	for _, rc := range ch.Rows {
		switch {
		case rc.Table == cmd["table"] && rc.ID == res.ID: // first: dismissing a conflict writes a conflicts row
			res.Row = rc.Row
		case rc.Table == "conflicts":
			res.Conflicts = append(res.Conflicts, rc.Row)
		}
	}
	return res
}

// write sends the invocation's commands and reports the outcome (contract §12 "Idempotency" and
// "Output"). A keyed invocation first looks up the changes already logged under its key.
func (c *call) write(plans []*planned) error {
	api, err := c.client()
	if err != nil {
		return err
	}
	clientID, err := c.clientID()
	if err != nil {
		return err
	}
	if c.keyed() {
		logged, err := c.logged(clientID)
		if err != nil {
			return err
		}
		if len(logged) > 0 {
			done, err := c.replay(plans, logged)
			if done || err != nil {
				return err
			}
		}
	}

	var batch []map[string]any
	var subjects []row // aligned with batch
	var outcomes []outcome
	for _, p := range plans {
		var extra []map[string]any
		if p.fill != nil {
			extra, err = p.fill(p.cmd)
			if errors.Is(err, errNoChange) {
				outcomes = append(outcomes, outcome{cmd: p.cmd, subject: p.subject, skipped: true})
				continue
			}
			if err != nil {
				return err
			}
		}
		batch = append(append(batch, p.cmd), extra...)
		subjects = append(subjects, p.subject)
		subjects = append(subjects, make([]row, len(extra))...)
	}
	for i, cmd := range batch {
		cmd["client_seq"] = i + 1
	}
	for start := 0; start < len(batch); start += maxBatch {
		chunk := batch[start:min(start+maxBatch, len(batch))]
		results, err := api.Push(c.ctx, clientID, contract.SchemaVersion(), chunk)
		if err != nil {
			return err
		}
		for i, r := range results {
			o := outcome{cmd: chunk[i], subject: subjects[start+i]}
			if r.Status == "applied" {
				o.result = resultOf(chunk[i], r.Seq, r.Duplicate, r.Change)
			} else {
				o.reject = r.Error
				if o.reject == nil {
					o.reject = &apiclient.Reject{Code: "internal", Message: "rejected without an error"}
				}
			}
			outcomes = append(outcomes, o)
		}
	}
	return c.reportWrite(outcomes)
}

// logged returns the changes already logged for clientID, in client_seq order.
func (c *call) logged(clientID string) ([]*apiclient.Change, error) {
	res, _, err := c.api.Query(c.ctx, `SELECT seq, client_id, client_seq, created_at, command, rows
		FROM changes WHERE client_id = ? ORDER BY client_seq`, []any{clientID})
	if err != nil {
		return nil, err
	}
	var out []*apiclient.Change
	for _, r := range res.Rows {
		if len(r) != 6 {
			return nil, fmt.Errorf("unexpected changes row %v", r)
		}
		cmdText, _ := r[4].(string)
		rowsText, _ := r[5].(string)
		data, err := json.Marshal(map[string]any{"seq": r[0], "client_id": r[1], "client_seq": r[2],
			"created_at": r[3], "command": json.RawMessage(cmdText), "rows": json.RawMessage(rowsText)})
		if err != nil {
			return nil, err
		}
		ch, err := apiclient.ParseChange(data)
		if err != nil {
			return nil, err
		}
		out = append(out, ch)
	}
	return out, nil
}

// replay handles a keyed invocation whose key already has logged changes. When every command is
// logged it reports the original results as duplicates and sends nothing (done). A logged command
// that differs from this invocation's fails with seq_reused. A partly logged invocation (a batch
// interrupted midway) returns done=false: write resends it whole and the server dedupes the
// applied prefix.
func (c *call) replay(plans []*planned, logged []*apiclient.Change) (bool, error) {
	bySeq := map[int64]*apiclient.Change{}
	for _, ch := range logged {
		bySeq[ch.ClientSeq] = ch
	}
	reused := func(ch *apiclient.Change) error {
		return &cliError{code: contract.RejectSeqReused, exit: exitReject, message: fmt.Sprintf(
			"idempotency key %q was already used for a different invocation (seq %d)",
			c.p.get("idempotency-key"), ch.Seq)}
	}
	missing := false
	for i, p := range plans {
		ch, ok := bySeq[int64(i+1)]
		if !ok {
			missing = true
			continue
		}
		if !sameCommand(p, ch.Command) {
			return true, reused(ch)
		}
	}
	extends := len(plans) == 1 && plans[0].extends
	for _, ch := range logged {
		if ch.ClientSeq > int64(len(plans)) && (!extends || missing) {
			return true, reused(ch)
		}
	}
	if missing {
		return false, nil
	}
	outcomes := make([]outcome, len(logged))
	for i, ch := range logged {
		outcomes[i] = outcome{cmd: ch.Command, result: resultOf(ch.Command, ch.Seq, true, ch)}
	}
	return true, c.reportWrite(outcomes)
}

// sameCommand compares a planned command with a logged one, ignoring the values of derived fields.
func sameCommand(p *planned, logged map[string]any) bool {
	want, got := clone(p.cmd), clone(logged)
	if want == nil || got == nil {
		return false
	}
	delete(want, "client_seq")
	delete(got, "client_seq")
	for _, path := range p.derived {
		mark(want, path, true)
		mark(got, path, false)
	}
	a, errA := json.Marshal(want)
	b, errB := json.Marshal(got)
	return errA == nil && errB == nil && bytes.Equal(a, b)
}

// mark replaces the value at path ("key" or "values.key") with a placeholder; add creates it.
func mark(cmd map[string]any, path string, add bool) {
	m := cmd
	if col, ok := strings.CutPrefix(path, "values."); ok {
		m, _ = cmd["values"].(map[string]any)
		path = col
	}
	if m == nil {
		return
	}
	if _, ok := m[path]; ok || add {
		m[path] = "\x00derived"
	}
}

func clone(m map[string]any) map[string]any {
	data, err := json.Marshal(m)
	if err != nil {
		return nil
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var out map[string]any
	if dec.Decode(&out) != nil {
		return nil
	}
	return out
}

// reportWrite prints the outcomes and returns the invocation's failure, if any: 4 when a command
// was rejected, else 5 when a conflict rule changed an outcome.
func (c *call) reportWrite(outcomes []outcome) error {
	var rejects []outcome
	var rules []string
	results := []writeResult{}
	for _, o := range outcomes {
		switch {
		case o.reject != nil:
			rejects = append(rejects, o)
		case !o.skipped:
			results = append(results, o.result)
			for _, cr := range o.result.Conflicts {
				if r := str(cr, "rule"); !slices.Contains(rules, r) {
					rules = append(rules, r)
				}
			}
		}
	}
	var fail error
	switch {
	case len(rejects) > 0:
		r := rejects[0]
		msg := fmt.Sprintf("rejected %s %s %s: %s", r.cmd["op"], r.cmd["table"], r.cmd["id"], r.reject.Message)
		if len(rejects) > 1 {
			msg += fmt.Sprintf(" (%d commands rejected)", len(rejects))
		}
		fail = &cliError{code: r.reject.Code, message: msg, exit: exitReject}
	case len(rules) > 0:
		fail = &cliError{code: rules[0], exit: exitConflict,
			message: "applied, but a conflict rule changed the outcome: " + strings.Join(rules, ", ")}
	}
	if c.json {
		if err := c.emit(map[string]any{"ok": fail == nil, "results": results}); err != nil {
			return err
		}
		return fail
	}
	for _, o := range outcomes {
		if o.reject == nil {
			c.printf("%s\n", describe(o))
		}
		for _, cr := range o.result.Conflicts {
			detail, _ := json.Marshal(cr["detail"])
			c.printf("  conflict %s %s: %s %s\n", str(cr, "id"), str(cr, "rule"), ruleSummary(str(cr, "rule")), detail)
		}
	}
	return fail
}

var opPast = map[string]string{
	"put": "created", "patch": "updated", "move": "moved", "delete": "deleted", "restore": "restored",
}

// describe is one line of human write output, e.g. `created task <id>: Buy paint`.
func describe(o outcome) string {
	table, _ := o.cmd["table"].(string)
	id, _ := o.cmd["id"].(string)
	verb := opPast[fmt.Sprint(o.cmd["op"])]
	r := o.result.Row
	if r == nil {
		verb = "unchanged"
		if r = o.subject; r == nil {
			r, _ = o.cmd["values"].(map[string]any)
		}
	}
	line := verb + " " + singular(table, r) + " " + id
	if l := label(r); l != "" {
		line += ": " + l
	}
	if o.result.Duplicate {
		line += " (duplicate)"
	}
	return line
}

func ruleSummary(rule string) string {
	for _, r := range contract.Get().ConflictRules {
		if r.ID == rule {
			return r.Summary
		}
	}
	return rule
}
