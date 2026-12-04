HueForge 3MF Workbench v1.1

Turns a HueForge STL and its describe.txt into a print-ready 3MF with the HueForge layer
heights and every filament change already set. Opens in Bambu Studio and OrcaSlicer.

OPEN
- Extract the ZIP and open hueforge-web/index.html in Chrome, Edge, Firefox or Safari.
  Keep all files in the folder together.
- Optional app mode: run start_local.py (or double-click start_local.bat on Windows /
  start_local.command on macOS). It opens http://127.0.0.1:8765 and can be installed as an
  app that works offline. Keep the terminal window open while you use it.
- Nothing is uploaded. No account, internet connection or external library is needed.

USE
1. Click "Choose STL" and pick the .stl HueForge exported.
2. Click "Choose describe.txt" and pick the description HueForge saved with it.
   (Or drop both files anywhere on the page. If one is missing, the page tells you which.)
3. Click Export 3MF.

IN THE SLICER
1. Open the 3MF in Bambu Studio or OrcaSlicer.
2. Pick your printer in the printer list. The 3MF has no printer profile, so it opens on a
   placeholder printer called "Select your printer(<file name>.3mf)". Choosing your own printer
   keeps the process settings, filament colours and filament changes.
   Bambu Studio may show a one-time "customized presets" notice the first time; it has a
   "don't show again" box.
3. Map the filament slots to your AMS or loaded spools, slice, and step through the filament
   changes in the preview before printing.

OPTIONAL
- The preview shows Flat colours by default: the filament printed on top at each point.
- Inspect layers and colours (tick box): step through the layers, switch the preview between
  Flat, Blended (approximate finished look) and 3D, correct filament colours, and change which
  slot a describe-file name uses. Not needed to export.
- Changed a colour? "Reset colours" puts every slot back to the colour in the describe file.
  It appears next to the colour strip, or above the slot list when Inspect is on.
- If a name in the describe file matches more than one filament, or the file has no colour
  codes, a box appears so you can fix it before exporting.

SETTINGS (top right)
- Printer profile: off by default. Tick "Include the Bambu Lab P2S 0.4 nozzle printer profile"
  to get the v0.9-style project that opens straight onto the P2S.
- Bed size: only used to centre the model and place the prime tower (default 256 x 256 mm).
- Purge: purge volumes are recalculated for your HueForge colours (Bambu's own formula).
  The purge multiplier starts at the template's 0.3; Bambu Studio's default is 1.0. Raise it if
  thin layers show colour bleed.
- Print settings: the recommended HueForge process settings by default, or your own walls,
  infill, shells, patterns and speeds.
- File name suffix, saved defaults, self-test, diagnostic report and log.

GOOD TO KNOW
- Process and filament values come from the bundled Bambu Studio template
  (0.08mm High Quality process, Bambu PLA Basic). Pick your own filament presets in the slicer
  if you use something other than PLA.
- 0.04 or 0.06 mm HueForge layers may be finer than your printer profile allows (often 0.08 mm).
  If the slicer refuses, lower the printer's minimum layer height.
- Swaps to the filament that is already loaded are kept as written. Every filament line in the
  describe file becomes its own slot.
- STL limit: 5 million triangles. This tool makes a 3MF project, not G-code.

FILES
index.html            page layout and styles
app.js                interface
engine.js             parsing, checks and 3MF building (no interface code)
template-data.js      the bundled Bambu Studio template, embedded so file:// works
templates/            the same template as a normal .3mf, for reference
sw.js, manifest.webmanifest, icon-*.png   offline app mode
start_local.*         local web server for app mode
