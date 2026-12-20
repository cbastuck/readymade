#pragma once

#import <AppKit/AppKit.h>

namespace hkp::plugin {

// The off-screen window a plugin's editor is hosted in. Menus of the views in it
// open inside the window, as part of its content: AppKit would move them onto
// the nearest screen, where they are far from the control they belong to, not in
// the captured frames, and on the server's display instead of the user's.
//
// Covers pop-up buttons, context menus and NSMenu's popUpMenuPositioningItem:.
// As in AppKit, opening a menu returns once it is closed, and the main run loop
// turns meanwhile. Closing the window closes its menu.
//
// Main thread only.
NSWindow* makeEditorWindow(NSRect frame);

} // namespace hkp::plugin
