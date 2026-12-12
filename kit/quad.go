package kit

import (
	"fmt"
	"math/rand"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	json "github.com/goccy/go-json"
)

var theQuad *Quad
var currentPresetSelections = struct {
	sync.RWMutex
	values map[string]string
}{
	values: map[string]string{},
}

type Quad struct {

	// Per-patch things
	patch      map[string]*Patch
	patchLogic map[string]*PatchLogic

	started   bool
	rand      *rand.Rand
	randMutex sync.Mutex
	saveMutex sync.Mutex
}

func NewQuad() *Quad {
	quad := &Quad{
		patch:      map[string]*Patch{},
		patchLogic: map[string]*PatchLogic{},
		rand:       rand.New(rand.NewSource(time.Now().UnixNano())),
	}
	return quad
}

func rememberPresetSelection(category string, patch string, filename string) {
	if filename == "_Current" {
		return
	}
	if patch == "" {
		patch = "*"
	}
	currentPresetSelections.Lock()
	currentPresetSelections.values[category+":"+patch] = filename
	currentPresetSelections.Unlock()
	NotifyStatusChanged()
}

func currentPresetSelectionSnapshot() map[string]string {
	currentPresetSelections.RLock()
	defer currentPresetSelections.RUnlock()
	snapshot := make(map[string]string, len(currentPresetSelections.values))
	for key, value := range currentPresetSelections.values {
		snapshot[key] = value
	}
	return snapshot
}

func (quad *Quad) Stop() {
	quad.started = false
}

func (quad *Quad) API(api string, apiargs map[string]string) (result string, err error) {

	switch api {

	case "get":
		return quad.onGet(apiargs)

	case "event":
		return "", fmt.Errorf("event no longer handled in Quadpro.API")

	case "ANO":
		quad.allNotesOff()
		return "", nil

	case "echo":
		value, ok := apiargs["value"]
		if !ok {
			value = "ECHO!"
		}
		return value, nil

	case "load":
		category, oksaved := apiargs["category"]
		if !oksaved {
			return "", fmt.Errorf("missing category parameter")
		}
		filename, oksaved := apiargs["filename"]
		if !oksaved {
			return "", fmt.Errorf("missing filename parameter")
		}
		// Loading a preset no longer turns off attract mode
		// theAttractManager.SetAttractMode(false)
		return "", quad.Load(category, filename)

	case "loadrand":
		category, oksaved := apiargs["category"]
		if !oksaved {
			return "", fmt.Errorf("missing category parameter")
		}
		return quad.loadQuadRand(category)

	case "save":
		category, oksaved := apiargs["category"]
		if !oksaved {
			return "", fmt.Errorf("missing category parameter")
		}
		filename, oksaved := apiargs["filename"]
		if !oksaved {
			return "", fmt.Errorf("missing filename parameter")
		}
		return "", quad.save(category, filename)

	case "test":
		ntimes := ArgToInt("ntimes", apiargs)
		intervalf, err := GetParamFloat("global.testgestureinterval")
		if err != nil {
			LogIfError(err)
			return "", err
		}
		testtype, oktype := apiargs["testtype"]
		if !oktype {
			testtype = ""
		}
		interval := time.Duration(intervalf * 1000000000)
		LogInfo("Quad.ExecuteAPI test start", "ntimes", ntimes, "interval", interval)
		quad.doTest(testtype, ntimes, interval)
		LogInfo("Quad.ExecuteAPI test end", "ntimes", ntimes, "interval", interval)
		return "", nil

	default:
		LogWarn("Quad.ExecuteAPI api is not recognized\n", "api", api)
		return "", fmt.Errorf("Quad.API unrecognized api=%s", api)
	}
}

var CursorSourceToQuadPreset ParamsMap

func (quad *Quad) Start() {

	if quad.started {
		LogInfo("Quad.Start: already started")
		return
	}
	quad.started = true

	buttonPath := ConfigFilePath("buttons.json")
	if PathExists(buttonPath) {
		bytes, err := os.ReadFile(buttonPath)
		if err != nil {
			LogError(fmt.Errorf("unable to read buttons.json"), "err", err)
		} else {
			var buttonMap map[string]any
			err = json.Unmarshal(bytes, &buttonMap)
			if err != nil {
				LogError(fmt.Errorf("unable to Unmarshal"), "buttonPath", buttonPath)
			} else {
				CursorSourceToQuadPreset = buttonMap
			}
		}
	}

	theCursorManager.AddCursorHandler("Quad", theQuad, "A", "B", "C", "D")

	ensureQuadDefaultTheme()

	_ = quad.addPatch("A")
	_ = quad.addPatch("B")
	_ = quad.addPatch("C")
	_ = quad.addPatch("D")

	err := quad.Load("quad", "_Current")
	LogIfError(err)
	ApplyModeStepperRoutes()
}

func (quad *Quad) Status(source string) string {
	return "status" + source
}

func (quad *Quad) PatchForCursorEvent(ce CursorEvent) (patch *Patch, button string) {
	source := ce.Source()
	// If the source has some patchLogic...
	patchLogic, ok := quad.patchLogic[source]
	if !ok {
		patch = nil
	} else {
		patch = patchLogic.patch
	}
	// If the source is a Button...
	_, ok = CursorSourceToQuadPreset[source]
	if ok {
		button = source
	}
	return patch, button
}

// allNotesOff silences every patch, whichever way it is making sound. A patch
// routed to the sample player never touches a MIDI synth, so sending ANO alone
// would leave a hung sample voice playing forever - nothing else stops one
// except a route change.
func (quad *Quad) allNotesOff() {
	for _, patch := range quad.patch {
		patch.Synth().SendANO()
		stopSamplePlaybackForPatch(patch.Name(), "ANO")
	}
}

func (quad *Quad) onCursorEvent(state ActiveCursor) error {

	// Real input turns attract mode off, but not on the first touch: it takes a
	// few of them close together (see noticeTouch), so that someone brushing
	// past the pads, or one stray reading from the depth camera, doesn't drop
	// the installation out of its attract loop.
	//
	// Only "down" counts, and the GID is what makes it a count of touches
	// rather than of events: a held contact re-sends "down", so noticeTouch
	// folds every event from one GID into a single touch.
	if !state.Current.IsAttractGenerated() && theAttractManager.AttractModeIsOn() {
		if state.Current.Ddu == "down" && theAttractManager.noticeTouch(state.Current.GID) {
			theAttractManager.SetAttractMode(false)
		}
	}
	if !state.Current.IsAttractGenerated() {
		// If it's not generated by the attract mode,
		// reset the attract timer for detecting idle time
		theAttractManager.noteAttractActivity()
	}

	if state.Button != "" {

		mmttButtonDepth := 0.1
		// To avoid false triggering, we only want to be triggered when the
		// Z depth is small, i.e. when something has just entered the button area.
		if state.Current.Ddu == "down" && state.Current.Pos.Z < mmttButtonDepth {
			val, ok := CursorSourceToQuadPreset[state.Button]
			preset, isString := val.(string)
			if !ok {
				LogInfo("No Preset is attached to button", "button", state.Button)
			} else if !isString {
				LogWarn("Button preset value is not a string, ignoring", "button", state.Button)
			} else {
				if theQuad != nil {
					LogOfType("cursor", "Button down", "z", state.Current.Pos.Z)
					err := theQuad.Load("quad", preset)
					if err != nil {
						return err
					}
					TheResolume().showText(preset)
				}
			}
		}
		// Buttons only do things on cursor down
		return nil
	}

	// For the moment, the cursor to patchLogic mapping is 1-to-1.
	// I.e. ce.Source of "A" maps to patchLogic "A"
	source := state.Current.Source()
	patchLogic, ok := quad.patchLogic[source]
	if !ok || patchLogic == nil {
		LogWarn("Source doesn't exist in patchLogic", "source", source)
		return nil
	}
	cursorStyle := patchLogic.patch.Get("misc.cursorstyle")
	gensound := IsTrueValue(patchLogic.patch.Get("misc.generatesound"))
	genvisual := IsTrueValue(patchLogic.patch.Get("misc.generatevisual"))
	attractSound := IsTrueValue(GetParamWithDefault("global.attractplaysound", "false"))
	// in attract mode, don't generate sound from attractMode cursors
	attractIsOn := theAttractManager.AttractModeIsOn()
	isAttractGenerated := state.Current.IsAttractGenerated()
	makeSound := false
	if !attractIsOn && !isAttractGenerated {
		makeSound = true
	}
	if attractIsOn && (attractSound || !isAttractGenerated) {
		makeSound = true
	}

	if gensound && makeSound {
		patchLogic.generateSoundFromCursor(state.Current, cursorStyle)
	}
	if genvisual {
		patchLogic.generateVisualsFromCursor(state.Current)
	}
	return nil
}

func (quad *Quad) onClientRestart(portnum int) {
	LogOfType("resolume", "quad got clientrestart", "portnum", portnum)
	// Refresh the patch that has that portnum
	for _, patch := range quad.patch {
		patch.RefreshAllIfPortnumMatches(portnum)
	}
}

func (quad *Quad) onGet(apiargs map[string]string) (result string, err error) {
	paramName, ok := apiargs["name"]
	if !ok {
		return "", fmt.Errorf("Quad.onPatchGet: Missing name argument")
	}
	if strings.HasPrefix(paramName, "global") {
		return GetParam(paramName)
	} else {
		return "", fmt.Errorf("Quad.onGet: can't handle parameter %s", paramName)
	}
}

func (quad *Quad) onMidiEvent(me MidiEvent) error {
	LogOfType("midi", "Quad.onMidiEvent", "me", me)
	return nil
}

func (quad *Quad) RandomPatchName() string {
	quad.randMutex.Lock()
	defer quad.randMutex.Unlock()
	return string("ABCD"[quad.rand.Intn(len(Patchs))])
}

func (quad *Quad) doTest(testtype string, ntimes int, interval time.Duration) {

	numsteps, err := GetParamInt("global.testgesturenumsteps")
	if err != nil {
		LogIfError(err)
		return
	}
	durfloat, err := GetParamFloat("global.testgestureduration")
	if err != nil {
		LogIfError(err)
		return
	}
	dur := time.Duration(durfloat * float64(time.Second))

	for n := 0; n < ntimes; n++ {

		switch testtype {
		case "":
			randomPatchName := quad.RandomPatchName()
			tag := randomPatchName + ",test"
			go theCursorManager.GenerateRandomGesture(tag, numsteps, dur)

		case "center":
			tag := "A,testcenter"
			half := interval / 2
			go theCursorManager.GenerateCenterGesture(tag, half)
		}

		time.Sleep(interval)
	}
}

func (quad *Quad) loadQuadRand(category string) (string, error) {

	arr, err := SavedFileList(category)
	if err != nil {
		return "", err
	}
	if len(arr) == 0 {
		// Taking a modulo of zero is a panic, not an error, and this runs on
		// the scheduler goroutine: attract mode calls it every
		// PresetChangeInterval. An empty category is reachable - a data
		// directory that was never seeded, or an operator who removed the last
		// quad preset - and _Current is not written until something saves it.
		return "", fmt.Errorf("loadQuadRand: no presets in category %s", category)
	}

	quad.randMutex.Lock()
	rn := quad.rand.Uint64() % uint64(len(arr))
	quad.randMutex.Unlock()

	err = quad.Load(category, arr[rn])
	if err != nil {
		LogIfError(err)
		return "", err
	}
	rememberPresetSelection(category, "*", arr[rn])

	for _, patch := range quad.patch {
		patch.RefreshAllPatchValues()
	}
	return arr[rn], err
}

func (quad *Quad) Load(category string, filename string) error {

	// Hold off sample-playback resyncs until all four patches are loaded, so
	// the whole quad costs one resync instead of one per patch per parameter.
	defer SuspendSamplePlaybackSync()()

	paramsMap, err := LoadParamsMapOfCategory(category, filename)
	if err != nil {
		LogIfError(err)
		return err
	}

	LogInfo("Quad.Load", "category", category, "filename", filename)

	var lasterr error

	if category == "global" {
		err := fmt.Errorf("HACK! quad.Load shouldn't load global parameters")
		LogError(err)
		lasterr = err
	} else {
		preserveRoutes := filename != "_Current"
		savedRoutes := map[string]string{}
		if preserveRoutes {
			for _, patch := range quad.patch {
				savedRoutes[patch.Name()] = patch.Get("stepper.route")
			}
		}
		for _, patch := range quad.patch {
			err := patch.loadNamedPreset(category, filename, paramsMap, savedRoutes[patch.Name()], preserveRoutes)
			if err != nil {
				LogIfError(err)
				lasterr = err
			}
		}
	}

	// Decide what _Current things we should save
	// when we load something.  E.g. if we're
	// loading a patch with something, we want to
	// then save the entire quad
	err = nil
	switch {
	case category == "global":
		// No need to save _Current if we're loading it.
		if filename != "_Current" {
			err = SaveCurrentGlobalParams()
		}
	case IsQuadCategory(category), category == "patch", category == "sound",
		category == "visual", category == "effect", category == "misc":
		// If we're loading a quad (including a themed quad directory) or a
		// patch (or something inside a patch, like sound, visual, etc), we
		// save the entire quad, since that's our real persistent state. The
		// live _Current always lives in the base quad directory regardless of
		// which theme the named preset came from.
		if filename != "_Current" {
			err = quad.saveQuad("_Current")
		}
	}
	if err != nil {
		LogIfError(err)
		lasterr = err
	}
	if lasterr == nil {
		rememberPresetSelection(category, "*", filename)
	}
	return lasterr
}

func (quad *Quad) save(category string, filename string) (err error) {

	LogOfType("saved", "Quad.save", "category", category, "filename", filename)

	switch {
	case category == "global":
		LogWarn("quad.save: shouldn't be saving global?")
		err = fmt.Errorf("quad.save: global shouldn't be handled here")
	case IsQuadCategory(category):
		// A quad preset is always saved as the real file in the master quad
		// directory (the complete set), and a link to it is saved in the
		// current theme.
		if err = quad.saveQuadToDir(quadCategoryBase, filename); err != nil {
			break
		}
		if isQuadThemeCategory(category) {
			err = writeQuadThemeLink(category, filename)
		}
	default:
		err = fmt.Errorf("quad.save: unhandled save category %s", category)
	}
	if err != nil {
		LogIfError(err)
	}
	return err
}

// saveQuad writes the live quad state into the base quad directory. This is
// used for the theme-independent _Current working state.
func (quad *Quad) saveQuad(quadName string) error {
	return quad.saveQuadToDir(quadCategoryBase, quadName)
}

// saveQuadToDir writes the live quad state as a real preset file into the given
// quad category directory. In practice this is always the master quad directory
// (named presets and _Current); theme directories only ever hold links.
func (quad *Quad) saveQuadToDir(category string, quadName string) error {
	// A slider can have multiple HTTP requests in flight, and editing all
	// patches also saves the same _Current file. Lock before taking the
	// snapshot so an older snapshot cannot overwrite a newer completed save.
	quad.saveMutex.Lock()
	defer quad.saveMutex.Unlock()

	path, err := WritableSavedFilePath(category, quadName, ".json")
	if err != nil {
		LogIfError(err)
		return err
	}

	LogOfType("saved", "Quad.saveQuad", "category", category, "quad", quadName)

	sortedPatchNames := []string{}
	for _, patch := range quad.patch {
		sortedPatchNames = append(sortedPatchNames, patch.Name())
	}
	sort.Strings(sortedPatchNames)

	params := make(map[string]string)
	for _, patchName := range sortedPatchNames {
		patch := quad.patch[patchName]
		sortedNames := patch.ParamNames()
		for _, fullName := range sortedNames {
			valstring := patch.Get(fullName)
			params[patch.Name()+"-"+fullName] = valstring
		}
	}
	data, err := json.MarshalIndent(struct {
		Params map[string]string `json:"params"`
	}{Params: params}, "", "    ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	// Atomic: _Current is the live state of the instrument and it is rewritten
	// on essentially every parameter change, so a power cut at a venue has a
	// constant chance of landing inside this write. os.WriteFile truncates
	// first, and quad.Start only LogIfErrors a _Current that won't parse, so a
	// short file comes back as all four patches at their defaults with nothing
	// on screen to say why.
	return WriteFileAtomic(path, data, 0644)
}

func (quad *Quad) addPatch(name string) *Patch {
	patch := NewPatch(name)
	quad.patch[name] = patch
	quad.patchLogic[name] = NewPatchLogic(patch)
	return patch
}

/*
func (quad *Quad) scheduleNoteNow(dest string, pitch, velocity uint8, duration Clicks) {
	LogInfo("Quad.scheculeNoteNow", "dest", dest, "pitch", pitch)
	pe := &PhraseElement{Value: NewNoteFull(0, pitch, velocity, duration)}
	phr := NewPhrase().InsertElement(pe)
	phr.Destination = dest
	SchedulePhrase(phr, CurrentClick(), dest)
}
*/
