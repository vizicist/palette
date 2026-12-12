package kit

import (
	"math"
	"time"
)

var interestAlgorithms = [...]string{"painting", "color", "geometry", "motion", "multitouch", "discovery"}

type interestPixel struct{ r, g, b byte }
type interestFrame struct {
	w, h        int
	rgb         []interestPixel
	luma        []float64
	captureTime time.Duration
}

func newInterestFrame(w, h int) *interestFrame {
	return &interestFrame{w: w, h: h, rgb: make([]interestPixel, w*h), luma: make([]float64, w*h)}
}

func (f *interestFrame) set(i int, r, g, b byte) {
	f.rgb[i] = interestPixel{r, g, b}
	f.luma[i] = (0.2126*float64(r) + 0.7152*float64(g) + 0.0722*float64(b)) / 255
}

func CaptureMonitorLuma(monitor, w, h int) ([]float64, error) {
	f, err := captureInterestFrame(monitor, w, h)
	if err != nil {
		return nil, err
	}
	return f.luma, nil
}

func unitScore(v float64) float64 { return math.Max(0, math.Min(1, v)) }

func (p interestPixel) difference(q interestPixel) float64 {
	return (math.Abs(float64(p.r)-float64(q.r)) + math.Abs(float64(p.g)-float64(q.g)) + math.Abs(float64(p.b)-float64(q.b))) / 765
}

// Surface measurements are in [0,1]. Color change includes changes between
// equally bright hues. Painting retains its original luma-only calculation.
type visualMetrics struct {
	Response    float64  `json:"response"`
	Richness    float64  `json:"richness"`
	Harmony     float64  `json:"harmony"`
	Composition float64  `json:"composition"`
	Symmetry    float64  `json:"symmetry"`
	Structure   float64  `json:"structure"`
	Persistence float64  `json:"persistence"`
	Evolution   float64  `json:"evolution"`
	Multitouch  float64  `json:"multitouch"`
	Novelty     *float64 `json:"novelty,omitempty"`
}

// Measure hue spread and the best fit to an analogous, complementary or
// triadic palette. Weight by chroma so white highlights and dark backgrounds
// do not dominate. A single hue earns harmony but limited richness.
func colorScores(hist [24]float64, n float64) (float64, float64) {
	total := 0.0
	for _, weight := range hist {
		total += weight
	}
	if total == 0 {
		return 0, 0
	}
	entropy, best := 0.0, 0.0
	for i, weight := range hist {
		if weight > 0 {
			p := weight / total
			entropy -= p * math.Log2(p)
		}
		band := func(center int) float64 {
			return hist[(center+23)%24] + hist[center%24] + hist[(center+1)%24]
		}
		analogous := band(i) + hist[(i+22)%24] + hist[(i+2)%24]
		complementary := band(i) + band(i+12)
		triadic := band(i) + band(i+8) + band(i+16)
		best = math.Max(best, math.Max(analogous, math.Max(complementary, triadic)))
	}
	strength := unitScore(total / (n * 0.035))
	return strength * (0.35 + 0.65*unitScore(entropy/1.6)), strength * unitScore(best/total)
}

func measureVisual(quiet, before, after *interestFrame) visualMetrics {
	w, h := after.w, after.h
	n := float64(w * h)
	var hist [24]float64
	var delta, edges, texture float64
	// Center each color channel before testing reflections and rotations.
	// Otherwise a large shared flat background would look highly symmetric.
	var mean [3]float64
	for i, p := range after.rgb {
		mean[0] += float64(p.r) / 255
		mean[1] += float64(p.g) / 255
		mean[2] += float64(p.b) / 255
		c := ColorFromRGB(float32(p.r), float32(p.g), float32(p.b))
		chroma := float64(c.saturation) * (1 - math.Abs(2*float64(c.luminance)-1))
		if chroma > 0.04 {
			hist[int(c.hue/15+0.5)%24] += chroma
		}
		idle := before.rgb[i].difference(quiet.rgb[i])
		delta += math.Max(0, p.difference(before.rgb[i])-3.6*idle-0.012)
		if i%w > 0 && i >= w {
			d := p.difference(after.rgb[i-1]) + p.difference(after.rgb[i-w])
			if d > 0.085 {
				edges++
			}
			texture += d
		}
	}
	for i := range mean {
		mean[i] /= n
	}
	var energy, cx, cy float64
	var correlations [4]float64
	for i, p := range after.rgb {
		x, y := i%w, i/w
		r, g, b := float64(p.r)/255-mean[0], float64(p.g)/255-mean[1], float64(p.b)/255-mean[2]
		e := r*r + g*g + b*b
		energy += e
		cx += e * ((float64(x)+0.5)/float64(w) - 0.5)
		cy += e * ((float64(y)+0.5)/float64(h) - 0.5)
		indices := [4]int{y*w + w - 1 - x, (h-1-y)*w + x, w*h - 1 - i, x*w + w - 1 - y}
		for k, j := range indices {
			if k == 3 && w != h {
				continue
			}
			q := after.rgb[j]
			correlations[k] += r*(float64(q.r)/255-mean[0]) + g*(float64(q.g)/255-mean[1]) + b*(float64(q.b)/255-mean[2])
		}
	}
	if energy/n < 0.00001 {
		return visualMetrics{}
	}
	contrast := unitScore(math.Sqrt(energy/(3*n)) / 0.10)
	detail := unitScore(edges / (0.035 * n))
	// Dense uncorrelated noise has many edges but very little coherence.
	coherence := 1 - unitScore((texture/n-0.28)/0.36)
	balance := 1 - unitScore(math.Hypot(cx, cy)/(0.6*energy))
	m := visualMetrics{Response: unitScore(delta / (n * 0.0005))}
	m.Structure = coherence * contrast * (0.35 + 0.65*detail)
	m.Composition = m.Structure * (0.55 + 0.45*balance)
	for _, corr := range correlations {
		m.Symmetry = math.Max(m.Symmetry, unitScore(corr/energy))
	}
	m.Richness, m.Harmony = colorScores(hist, n)
	return m
}

// Compare the stroke just before release and two later captures to the
// cleared canvas. Overlap measures surviving marks. Change in both intervals
// distinguishes sustained evolution from a single flash or instant erasure.
func measureTrail(base, end, early, late *interestFrame) (float64, float64) {
	var energy, retained, first, second, later float64
	for i, p := range base.rgb {
		a, b, c := p.difference(end.rgb[i]), p.difference(early.rgb[i]), p.difference(late.rgb[i])
		energy += a
		retained += math.Min(a, (b+c)/2)
		first += end.rgb[i].difference(early.rgb[i])
		second += early.rgb[i].difference(late.rgb[i])
		later += b + c
	}
	if energy < 0.0001*float64(len(base.rgb)) {
		return 0, 0
	}
	return unitScore(retained / energy), unitScore(math.Sqrt(first*second)/(0.35*energy)) * unitScore(later/energy)
}

// Independent moves while both touches are held must elicit a response on
// both paths. Non-local transformations receive partial credit.
func touchScore(response float64, painting PaintingMetrics) float64 {
	return response * (0.55 + 0.45*painting.Localization)
}

func (m visualMetrics) score(algorithm string, painting float64, weights discoveryFeatures) float64 {
	// Only a visually structured, gesture-responsive result can qualify.
	// A little contrast is enough for sparse motion and touch probes.
	gate := m.Response * unitScore(m.Structure/0.18)
	switch algorithm {
	case "color":
		return gate * (0.50*m.Richness + 0.25*m.Harmony + 0.25*m.Composition)
	case "geometry":
		return gate * (0.55*m.Symmetry + 0.30*m.Composition + 0.15*m.Structure)
	case "motion":
		return gate * (0.45*m.Evolution + 0.35*m.Persistence + 0.20*m.Composition)
	case "multitouch":
		return unitScore(m.Structure/0.08) * m.Multitouch
	case "discovery":
		if m.Novelty == nil {
			return 0
		}
		var quality, total float64
		for i, value := range m.features() {
			quality += value * weights[i]
			total += weights[i]
		}
		novelty := *m.Novelty
		return gate * math.Sqrt(quality/total*novelty)
	default:
		return painting
	}
}
