package kit

// Automatic "interestingness" evaluation of the visual output, used to
// filter random patches by their response to cursor gestures.
//
// After Rand is applied, StartInterestEvaluation draws known strokes while
// sampling the Resolume output. The selected algorithm determines which
// gestures to probe and how to weight the results.

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// Size of the downscaled capture the metrics run on.
	interestCaptureSize = 128
	// Keep the 1:3 background/response ratio at both sampling speeds so
	// the idle motion correction is the same for luma and RGB captures.
	interestQuietDelay    = 100 * time.Millisecond
	interestResponseDelay = 300 * time.Millisecond
	// Default minimum score for accepting a random patch.
	interestLevelDefault = 0.80
)

// InterestMetrics holds the sub-metrics and combined score of one sample.
type InterestMetrics struct {
	Mean     float64 `json:"mean"`     // average luma
	Stddev   float64 `json:"stddev"`   // luma spread; near 0 for blank or all-white
	EdgeFrac float64 `json:"edgefrac"` // fraction of pixels on a strong gradient
	Entropy  float64 `json:"entropy"`  // luma histogram entropy, normalized 0..1
	NonBlack float64 `json:"nonblack"` // fraction of pixels above near-black
	Temporal float64 `json:"temporal"` // mean abs luma change since last sample
	Score    float64 `json:"score"`    // combined 0..1 interestingness
}

// computeInterestMetrics scores one luma frame (values 0..1, w*h pixels).
// prev is the previous sample's luma for the temporal term, or nil.
func computeInterestMetrics(luma []float64, w int, h int, prev []float64) InterestMetrics {

	m := InterestMetrics{}
	n := float64(len(luma))
	if n == 0 {
		return m
	}

	// Mean and stddev.
	sum := 0.0
	for _, v := range luma {
		sum += v
	}
	m.Mean = sum / n
	varsum := 0.0
	for _, v := range luma {
		d := v - m.Mean
		varsum += d * d
	}
	m.Stddev = math.Sqrt(varsum / n)

	// Edge fraction via Sobel gradient magnitude.
	edges := 0
	for y := 1; y < h-1; y++ {
		for x := 1; x < w-1; x++ {
			i := y*w + x
			gx := luma[i-w+1] + 2*luma[i+1] + luma[i+w+1] -
				luma[i-w-1] - 2*luma[i-1] - luma[i+w-1]
			gy := luma[i+w-1] + 2*luma[i+w] + luma[i+w+1] -
				luma[i-w-1] - 2*luma[i-w] - luma[i-w+1]
			if math.Sqrt(gx*gx+gy*gy) > 0.4 {
				edges++
			}
		}
	}
	interior := float64((w - 2) * (h - 2))
	if interior > 0 {
		m.EdgeFrac = float64(edges) / interior
	}

	// Luma histogram entropy, normalized to 0..1 by the maximum possible.
	const bins = 32
	var hist [bins]float64
	for _, v := range luma {
		b := int(v * bins)
		if b >= bins {
			b = bins - 1
		}
		hist[b]++
	}
	entropy := 0.0
	for _, c := range hist {
		if c > 0 {
			p := c / n
			entropy -= p * math.Log2(p)
		}
	}
	m.Entropy = entropy / math.Log2(bins)

	// Fraction of pixels that aren't near-black.
	nonblack := 0
	for _, v := range luma {
		if v > 0.06 {
			nonblack++
		}
	}
	m.NonBlack = float64(nonblack) / n

	// Mean abs change from the previous sample.
	if prev != nil && len(prev) == len(luma) {
		diff := 0.0
		for i, v := range luma {
			diff += math.Abs(v - prev[i])
		}
		m.Temporal = diff / n
	}

	// Combine multiplicatively over saturating curves so any catastrophic
	// failure (blank, all-white, no edges) zeroes the score, while
	// good-enough metrics don't over-reward.
	sat := func(x, target float64) float64 {
		if x >= target {
			return 1.0
		}
		return x / target
	}
	m.Score = sat(m.Stddev, 0.10) *
		sat(m.EdgeFrac, 0.03) *
		sat(m.Entropy, 0.45) *
		sat(m.NonBlack, 0.08)
	if prev != nil {
		// A completely static image is half as interesting.
		m.Score *= 0.5 + 0.5*sat(m.Temporal, 0.005)
	}
	return m
}

// The most recent evaluation result, readable via the global.interest_score
// API.
type interestResult struct {
	EarlyRejection string          `json:"earlyRejection,omitempty"`
	Algorithm      string          `json:"algorithm"`
	Visual         visualMetrics   `json:"visual"`
	Evaluation     int64           `json:"evaluation"`
	Category       string          `json:"category"`
	Patch          string          `json:"patch"`
	Time           string          `json:"time"`
	Samples        int             `json:"samples"`
	Score          float64         `json:"score"`
	Last           InterestMetrics `json:"last"`
	Appearance     float64         `json:"appearance"`
	Painting       PaintingMetrics `json:"painting"`
	Level          float64         `json:"level"`
	Accepted       bool            `json:"accepted"`
	Error          string          `json:"error,omitempty"`
}

var (
	interestMutex      sync.Mutex
	lastInterestResult *interestResult
	discoveryResults   discoveryHistory
	// Bumped on every new evaluation; an in-flight one abandons itself
	// when it notices it has been superseded.
	interestGeneration atomic.Int64
)

// LastInterestScoreJSON returns the most recent evaluation as JSON.
func LastInterestScoreJSON() (string, error) {
	interestMutex.Lock()
	defer interestMutex.Unlock()
	if lastInterestResult == nil {
		return "{}", nil
	}
	bytes, err := json.Marshal(lastInterestResult)
	if err != nil {
		return "", fmt.Errorf("LastInterestScoreJSON: %w", err)
	}
	return string(bytes), nil
}

func setInterestResult(r *interestResult) {
	interestMutex.Lock()
	defer interestMutex.Unlock()
	if interestGeneration.Load() != r.Evaluation {
		return
	}
	if r.Algorithm == "discovery" && r.Error == "" && r.EarlyRejection == "" {
		discoveryResults.record(r)
	}
	lastInterestResult = r
}

// StartInterestEvaluation kicks off an asynchronous evaluation of the
// current output for a patch and category: draw controlled strokes, sample
// their spatial response on the output monitor, and report acceptance.
// patch may be "*" to spread the gestures over all four patches (they share
// params after a Rand in all-patches mode).
func StartInterestEvaluation(patch string, category string) (int64, error) {

	enabled, err := GetParamBool("global.interesteval")
	if err == nil && !enabled {
		return 0, nil
	}

	// Validate the requested patch and category before starting the probes.
	paramPatch := patch
	if paramPatch == "*" {
		paramPatch = "A"
	}
	p, ok := Patchs[paramPatch]
	if !ok {
		return 0, fmt.Errorf("StartInterestEvaluation: no such patch %s", paramPatch)
	}
	hasCategory := false
	prefix := category + "."
	for _, nm := range p.ParamNames() {
		if len(nm) > len(prefix) && nm[:len(prefix)] == prefix {
			hasCategory = true
			break
		}
	}
	if !hasCategory {
		return 0, fmt.Errorf("StartInterestEvaluation: no params for category %s", category)
	}

	algorithm := GetParamWithDefault("global.interestalgorithm", "painting")
	if !slices.Contains(interestAlgorithms[:], algorithm) {
		return 0, fmt.Errorf("unknown interest algorithm %q", algorithm)
	}
	gen := interestGeneration.Add(1)
	go runInterestEvaluation(gen, patch, category, algorithm)
	return gen, nil
}

// Cancel only the caller's evaluation, leaving newer evaluations alone.
func CancelInterestEvaluation(gen int64) {
	interestGeneration.CompareAndSwap(gen, gen+1)
}

func runInterestEvaluation(gen int64, patch, category, algorithm string) {
	cancelled := func() bool { return interestGeneration.Load() != gen }
	monitor, err := GetParamInt("global.interestmonitor")
	if err != nil {
		monitor = -1
	}
	request := interestResult{Evaluation: gen, Patch: patch, Category: category, Algorithm: algorithm}
	result := request
	cm := theCursorManager
	probe := interestProbe{
		quickReject: GlobalParams.GetBoolValue("global.interestquickreject"),
		transform:   currentInterestCursorTransform(),
		novelty:     savedPatchNovelty,
		level: func() float64 {
			level, err := GetParamFloat("global.interestlevel")
			if err != nil {
				return interestLevelDefault
			}
			return level
		},
		capture: interestMonitorCapture(monitor),
		sleep:   time.Sleep, cancelled: cancelled,
		nextID: cm.UniqueGID,
		send: func(id int, tag, event string, pos CursorPos) {
			cm.ExecuteCursorEvent(NewCursorEvent(id, tag, event, pos))
		},
		clear: func(name string) {
			if p := Patchs[name]; p != nil {
				p.clearGraphics()
			}
		},
	}
	if e := probe.evaluate(&result); e != nil {
		// Never publish the unfinished sums as a normalized score.
		result = request
		result.Error = e.Error()
	}
	if cancelled() {
		return
	}
	result.Time = time.Now().Format(time.RFC3339)
	if result.Error != "" {
		LogWarn("interest evaluation failed", "err", result.Error)
	} else {
		LogInfo("interest evaluation", "patch", patch, "category", category, "algorithm", algorithm,
			"score", result.Score, "painting", result.Painting.Score, "appearance", result.Appearance,
			"samples", result.Samples, "level", result.Level, "accepted", result.Accepted,
			"earlyRejection", result.EarlyRejection)
	}
	setInterestResult(&result)
}

func interestMonitorCapture(monitor int) func() (*interestFrame, error) {
	return func() (*interestFrame, error) {
		start := time.Now()
		f, err := captureInterestFrame(monitor, interestCaptureSize, interestCaptureSize)
		if err == nil {
			f.captureTime = time.Since(start)
		}
		return f, err
	}
}

// Keep event delivery, display and timing separate from the scoring logic.
// A cancelled test must release every cursor even after a failed capture.
type interestProbe struct {
	quickReject bool
	transform   interestCursorTransform
	novelty     func(string, func() bool) (float64, error)
	level       func() float64
	capture     func() (*interestFrame, error)
	sleep       func(time.Duration)
	cancelled   func() bool
	nextID      func() int
	send        func(int, string, string, CursorPos)
	clear       func(string)
}

func (p interestProbe) evaluate(r *interestResult) error {
	strokes := interestPaintingStrokes()
	type comparison struct {
		novelty float64
		err     error
	}
	var scan chan comparison
	var stopScan atomic.Bool
	defer stopScan.Store(true)
	for i, stroke := range strokes {
		if p.cancelled() {
			return nil
		}
		patch := r.Patch
		if patch == "*" {
			patch = string("ABCD"[i])
		}
		// The paired stroke travels in the opposite direction on the other
		// side of the canvas. Move one finger at a time to isolate responses.
		if err := p.stroke(r, patch, [2][3]CursorPos{stroke, strokes[i^1]}, p.quickReject && i == 0); err != nil {
			return err
		}
		if r.EarlyRejection != "" || p.cancelled() {
			break
		}
		// Hide the library scan behind the remaining three strokes. A
		// buffered result lets the worker exit on cancellation or error.
		if i == 0 && r.Algorithm == "discovery" {
			scan = make(chan comparison, 1)
			go func(pads string) {
				d, err := p.novelty(pads, func() bool { return stopScan.Load() || p.cancelled() })
				scan <- comparison{d, err}
			}(r.Patch)
		}
	}
	if p.cancelled() || r.Samples == 0 {
		return nil
	}
	if scan != nil {
		c := <-scan
		if c.err != nil {
			return c.err
		}
		if p.cancelled() {
			return nil
		}
		r.Visual.Novelty = &c.novelty
	}
	n := float64(r.Samples)
	r.Appearance /= n
	r.Painting.Response /= n
	r.Painting.Localization /= n
	r.Painting.Score /= n
	m := &r.Visual
	m.Response /= n
	m.Richness /= n
	m.Harmony /= n
	m.Composition /= n
	m.Structure /= n
	m.Symmetry /= n
	if r.EarlyRejection != "" {
		// The first stroke is diagnostic only. Never publish its partial
		// score as a completed evaluation or train Discovery with it.
		r.Score = 0
		return nil
	}
	m.Persistence /= float64(len(strokes))
	m.Evolution /= float64(len(strokes))
	m.Multitouch /= float64(len(strokes))
	// A slider change during a stroke should affect this candidate without
	// repeating the gestures. Discovery also uses this level for its weights.
	r.Level = p.level()
	var weights discoveryFeatures
	if r.Algorithm == "discovery" {
		interestMutex.Lock()
		weights = discoveryResults.weights(r.Level)
		interestMutex.Unlock()
	}
	r.Score = m.score(r.Algorithm, r.Score/n, weights)
	r.Accepted = acceptsPaintingScore(r.Score, r.Level)
	return nil
}

// The first of four equally sized strokes doubles as the quick test.
// Apart from a completely unresponsive stroke, reject only when perfect
// remaining samples still couldn't meet the current threshold. In particular,
// allow dark marks, sparse brushes and movement away from the cursor.
func (r *interestResult) screenFirstStroke() string {
	n := float64(r.Samples)
	best := func(sum float64) float64 { return (sum/n + 3) / 4 }
	m := r.Visual
	response := m.Response
	upper := best(response) // Discovery's quality and novelty factors are at most 1.
	switch r.Algorithm {
	case "painting":
		response = r.Painting.Response
		upper = best(r.Score)
	case "multitouch":
		upper = (m.Multitouch + 3) / 4
	case "color", "geometry", "motion":
		optimistic := visualMetrics{
			Response: upper, Structure: best(m.Structure), Composition: best(m.Composition),
			Richness: best(m.Richness), Harmony: best(m.Harmony), Symmetry: best(m.Symmetry),
			// The first post-release sample hasn't happened yet.
			Persistence: 1, Evolution: 1,
		}
		upper = optimistic.score(r.Algorithm, 0, discoveryFeatures{})
	}
	if response == 0 {
		return "no response"
	}
	if upper+1e-9 < unitScore(r.Level) {
		return "below threshold"
	}
	return ""
}

func (p interestProbe) stroke(r *interestResult, patch string, paths [2][3]CursorPos, screen bool) error {
	speed := time.Duration(1)
	if r.Algorithm == "motion" || r.Algorithm == "multitouch" || r.Algorithm == "discovery" {
		speed = 2
	}
	p.clear(patch)
	p.sleep(150 * time.Millisecond / speed)
	tag := patch + ",interest"
	fingers := 1
	if r.Algorithm == "multitouch" || r.Algorithm == "discovery" {
		fingers = 2
	}
	var ids [2]int
	var current [2]CursorPos
	var active [2]bool
	release := func() {
		for i, down := range active {
			if down {
				p.send(ids[i], tag, "up", current[i])
				active[i] = false
			}
		}
	}
	defer release()
	var base, end *interestFrame
	var touches [2]float64
	for step := 0; step < 3; step++ {
		for finger := 0; finger < fingers; finger++ {
			if p.cancelled() {
				return nil
			}
			// Between moves the last response is also the first idle frame.
			// Reuse it at double speed to save a monitor capture per move.
			quiet := end
			if quiet == nil || speed == 1 {
				var err error
				quiet, err = p.capture()
				if err != nil {
					return err
				}
			}
			// At double speed, aim for 50 ms between the starts of the
			// idle captures. Leave the full render delay after each event.
			quietDelay := interestQuietDelay / speed
			if speed == 2 {
				quietDelay -= quiet.captureTime
			}
			if quietDelay > 0 {
				p.sleep(quietDelay)
			}
			before, err := p.capture()
			if err != nil {
				return err
			}
			if p.cancelled() {
				return nil
			}
			if base == nil {
				base = before
			}
			pos := paths[finger][step]
			event := "drag"
			if !active[finger] {
				event = "down"
				ids[finger] = p.nextID()
				current[finger] = pos
			}
			start := p.transform.screenPosition(current[finger])
			current[finger], active[finger] = pos, true
			p.send(ids[finger], tag, event, pos)
			p.sleep(interestResponseDelay / speed)
			if p.cancelled() {
				return nil
			}
			end, err = p.capture()
			if err != nil {
				return err
			}
			touch := r.sample(quiet, before, end, start, p.transform.screenPosition(pos))
			// Score only moves made while the other touch is already down.
			if step > 0 {
				touches[finger] += touch / 2
			}
		}
	}
	release()
	r.Visual.Multitouch += math.Min(touches[0], touches[1])
	if screen && !p.cancelled() {
		r.Level = p.level()
		r.EarlyRejection = r.screenFirstStroke()
		if r.EarlyRejection != "" {
			return nil
		}
	}
	if r.Algorithm == "motion" || r.Algorithm == "discovery" {
		// Sample at 225 and 750 ms after release.
		p.sleep(225 * time.Millisecond)
		if p.cancelled() {
			return nil
		}
		early, err := p.capture()
		if err != nil {
			return err
		}
		if delay := 525*time.Millisecond - early.captureTime; delay > 0 {
			p.sleep(delay)
		}
		if p.cancelled() {
			return nil
		}
		late, err := p.capture()
		if err != nil {
			return err
		}
		persistence, evolution := measureTrail(base, end, early, late)
		r.Visual.Persistence += persistence
		r.Visual.Evolution += evolution
	}
	return nil
}

func (r *interestResult) sample(quiet, before, after *interestFrame, start, expected CursorPos) float64 {
	idle := make([]float64, len(before.luma))
	for i, v := range before.luma {
		idle[i] = math.Abs(v-quiet.luma[i]) * float64(interestResponseDelay) / float64(interestQuietDelay)
	}
	frame := computeInterestMetrics(after.luma, after.w, after.h, before.luma)
	response := computePaintingMetrics(before.luma, after.luma, idle, after.w, after.h, start, expected)
	LogOfType("cursor", "painting spatial response", "expectedX", expected.X, "expectedY", expected.Y,
		"observedX", response.centerX, "observedY", response.centerY, "response", response.Response, "localization", response.Localization)
	r.Last = frame
	r.Appearance += frame.Score
	r.Painting.Response += response.Response
	r.Painting.Localization += response.Localization
	r.Painting.Score += response.Score
	r.Score += paintingInterestScore(frame.Score, response)
	r.Samples++
	if r.Algorithm == "painting" {
		return 0
	}
	m := measureVisual(quiet, before, after)
	r.Visual.Response += m.Response
	r.Visual.Richness += m.Richness
	r.Visual.Harmony += m.Harmony
	r.Visual.Composition += m.Composition
	r.Visual.Symmetry += m.Symmetry
	r.Visual.Structure += m.Structure
	return touchScore(m.Response, response)
}
