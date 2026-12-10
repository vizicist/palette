## Building Palette software from the source code

### Windows development shortcuts

Run these from `build/windows` (or invoke the batch file by its full path):

- `doitall` runs the complete test, build, package, install, and start sequence.
- `doit` installs already rebuilt artifacts and starts Palette. It does not run
  tests, compilers, package downloads, or installer packaging.
- `doit -DryRun` shows pending updates without changing files or processes.
- `doit engineonly` starts just the engine when a start is needed.

The minimal workflow finds executables left by `go build .` under `cmd/palette`,
`cmd/palette_engine`, `cmd/palette_monitor`, `cmd/palette_chat`, and
`cmd/palette_hub`; FFGL DLL/PDB outputs under `ffgl/binaries/x64/Release`; and
`bin`/`ffgl` outputs in the Windows build staging directory. It installs only
newer files whose contents differ. Ready app and active-data installers in
`release` are installed only when newer than the corresponding install receipt.
An app package takes precedence over older standalone outputs.

If updates are needed, Palette is stopped, the updates are installed, and Palette
is started again. With no pending updates, a running Palette is left alone and a
stopped Palette is started. The workflow honors `PALETTE`, `PALETTE_DATAROOT`,
and `PALETTE_DATA`, with the normal per-user installation as the fallback.

The minimal workflow backs up replaced standalone binaries and preserves existing
presets and configuration when installing a data package. New defaults can be
added; existing settings stay as they are. Backups are kept under the Palette
data root's `backups/doit-*` folder. Use `doitall` for the full installer update
behavior, or merge specific default-data changes when you want to update an
existing configuration file.

### Full build setup

NOTE: these instructions describe how
to recompile the Palette software from scratch.
If instead you just want to install it using one of the
released installation packages, use
<a href=installation.md>these instructions</a>

In the list below, the === instructions are only appropriate for machines that will be maintained remotely.

- Please send email to me@timthompson.com if these instructions don't work for you.

- When given a choice between 64-bit and 32-bin installations, choose 64-bit.

=== In a fresh Windows install, use spacepalette@gmail.com for the Microsoft and Google accounts.

=== Install Chrome, log in as spacepalette@gmail.com

=== Set up remotedesktop.google.com

- Install github desktop from https://desktop.github.com

- Install git from https://gitforwindows.org

- Use the github desktop (or CLI if you prefer) to clone this repo:
      https://github.com/vizicist/palette.git into
  into this directory: 
	%USERPROFILE%\Github\palette
   may take a while, and you can continue on to the next steps while that cooks.

- In your Environment Variables:
	- Add %USERPROFILE%\Github\palette\scripts to your PATH
 	- Add C:\Program Files\Git\bin to your PATH
	- Add C:\Program Files\Git\usr\bin to your PATH
 	- Add %USERPROFILE%\mingw64\bin to your PATH (adjust path if installed elsewhere)
	- Add the following new environment variables:
```
 PALETTE=%LOCALAPPDATA%\Programs\Palette
 PALETTE_SOURCE=%USERPROFILE%\Github\palette
```

- Install Go version 1.19 or later from https://golang.org/dl/

- Install Python 3.9.6 (64-bit) or later, using the dowload site on python.org,
  and select the option for adding it to your PATH.
  DO NOT INSTALL python FROM THE WINDOWS STORE!

- Install Visual Studio Code from https://code.visualstudio.com/download

- Install Visual Studio 2022 Community from https://visualstudio.microsoft.com/vs/community/

	- In the Workload tab, select "Visual C++ Build Tools".
	- Include a Windows 10 or Windows 11 SDK; the bespoke installer build uses
	  the SDK's Manifest Tool (`mt.exe`) to mark its executables as per-user.
<p>

- Install mingw64 to get the gcc compiler.
The last time I installed it from https://github.com/niXman/mingw-builds-binaries, and it may be necessary to download
the "online installer" and execute it from the Explorer, selecting "more info" to allow installation of an unsigned package.
The version of gcc I'm using gives this output from 'gcc --version' -
gcc (x86_64-win32-seh-rev1, Built by MinGW-Builds project) 14.2.0

- In Visual Studio Code, click on the "extensions marketplace" icon (four little squares) on the left side.
  In the "Search Extensions" field, enter "go", and install the Go language support.
  Also install Python language support.
  Other pieces of the Go toolchain will be offered to you automatically within VSCode.

- in a cmd window, cd to %PALETTE_SOURCE% and execute:

```
go get gitlab.com/gomidi/midi/v2/drivers/rtmididrv
cd cmd\palette
go mod tidy
```

- install LoopBe30 from https://nerds.de/en/loopbe30.html, and use its systray item to
turn off Shortcut Detection and enable 16 ports (which requires a reboot).

- install Kinect Runtime v1.7, Kinect SDK v1.7, and Kinect Developer Toolkit v1.7.0

- To compile everything, use a newly-created "cmd" window (so that the changes to PATH and the environment variable are reflected) and enter these lines:

```
cd %PALETTE_SOURCE%\build\windows
build
```

- Install SenselApp0.19.32 (for the Morph)

- Other useful things to install are:  7zip, sharpkeys
- The result is two self-contained installer executables in the `release`
  directory: the Palette application installer and the `data_default`
  installer. These are built by Palette's Go-based installer packager and do
  not require a third-party installer compiler. Execute both to install
  Palette.

- If this is the first time you've run the Palette software, you should follow the instructions for one-time steps
<a href=installation.md>here</a>.

- After that, you're ready to start using the Palette, as described 
<a href=starting_and_using.md>here</a>.

