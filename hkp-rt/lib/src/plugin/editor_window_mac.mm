#include "./editor_window_mac.h"

#include <objc/runtime.h>

#include <algorithm>
#include <cmath>

namespace {

constexpr CGFloat kRowHeight = 20;
constexpr CGFloat kSeparatorHeight = 9;
constexpr CGFloat kPadding = 4;
constexpr CGFloat kTitleInset = 22; // room for the checkmark
constexpr CGFloat kArrowWidth = 18;
constexpr CGFloat kIconSize = 16;

// How far the pointer moves from where it opened the menu before releasing it
// chooses an item. A plain click leaves the menu open.
constexpr CGFloat kDragThreshold = 4;

// macOS virtual key codes.
enum : unsigned short
{
  kKeyReturn = 36,
  kKeySpace = 49,
  kKeyEscape = 53,
  kKeyEnter = 76,
  kKeyLeft = 123,
  kKeyRight = 124,
  kKeyDown = 125,
  kKeyUp = 126,
};

} // namespace

// One open menu or submenu.
@interface HkpEditorMenuPanel : NSView
@property(nonatomic, readonly) NSMenu* shownMenu;
@property(nonatomic) NSInteger highlighted; // index into the rows, or -1
- (instancetype)initWithMenu:(NSMenu*)menu skipFirst:(BOOL)skipFirst minWidth:(CGFloat)minWidth;
- (NSMenuItem*)highlightedItem; // nil unless it can be chosen
- (NSInteger)rowAt:(NSPoint)point;
- (NSRect)rectOfRow:(NSInteger)row;
- (void)scrollBy:(CGFloat)delta;
- (void)revealRow:(NSInteger)row;
- (void)revealCheckedRow;
- (void)moveHighlightBy:(NSInteger)step;
@end

@implementation HkpEditorMenuPanel
{
  NSArray<NSMenuItem*>* _rows;
  NSFont* _font;
  CGFloat _scroll;
}

- (instancetype)initWithMenu:(NSMenu*)menu skipFirst:(BOOL)skipFirst minWidth:(CGFloat)minWidth
{
  self = [super initWithFrame:NSZeroRect];
  if (self)
  {
    _shownMenu = menu;
    _highlighted = -1;
    _font = [NSFont menuFontOfSize:0];

    NSMutableArray<NSMenuItem*>* rows = [NSMutableArray array];
    CGFloat titles = 0;
    for (NSInteger i = skipFirst ? 1 : 0; i < menu.numberOfItems; ++i)
    {
      NSMenuItem* item = [menu itemAtIndex:i];
      if (item.hidden || item.alternate)
      {
        continue;
      }
      [rows addObject:item];
      titles = std::max(titles, [self titleOf:item enabled:YES highlighted:NO].size.width
                                  + (item.image ? kIconSize + 4 : 0)
                                  + item.indentationLevel * 10
                                  + (item.hasSubmenu ? kArrowWidth : 0));
    }
    _rows = rows;
    [self setFrameSize:NSMakeSize(std::max(minWidth, std::ceil(titles) + kTitleInset + 12), [self contentHeight])];
  }
  return self;
}

- (BOOL)isFlipped
{
  return YES;
}

- (NSAttributedString*)titleOf:(NSMenuItem*)item enabled:(BOOL)enabled highlighted:(BOOL)highlighted
{
  NSColor* color = highlighted ? NSColor.selectedMenuItemTextColor
                 : enabled     ? NSColor.labelColor
                               : NSColor.disabledControlTextColor;
  if (item.attributedTitle.length > 0)
  {
    NSMutableAttributedString* title = [item.attributedTitle mutableCopy];
    if (highlighted || !enabled)
    {
      [title addAttribute:NSForegroundColorAttributeName value:color range:NSMakeRange(0, title.length)];
    }
    return title;
  }
  return [[NSAttributedString alloc] initWithString:item.title ?: @""
                                         attributes:@{NSFontAttributeName: _font, NSForegroundColorAttributeName: color}];
}

- (CGFloat)heightOfRow:(NSInteger)row
{
  return _rows[row].separatorItem ? kSeparatorHeight : kRowHeight;
}

- (CGFloat)contentHeight
{
  CGFloat height = 2 * kPadding;
  for (NSInteger row = 0; row < static_cast<NSInteger>(_rows.count); ++row)
  {
    height += [self heightOfRow:row];
  }
  return height;
}

- (NSRect)rectOfRow:(NSInteger)row
{
  CGFloat y = kPadding - _scroll;
  for (NSInteger i = 0; i < row; ++i)
  {
    y += [self heightOfRow:i];
  }
  return NSMakeRect(0, y, self.bounds.size.width, [self heightOfRow:row]);
}

- (NSInteger)rowAt:(NSPoint)point
{
  if (!NSPointInRect(point, self.bounds))
  {
    return -1;
  }
  for (NSInteger row = 0; row < static_cast<NSInteger>(_rows.count); ++row)
  {
    if (NSPointInRect(point, [self rectOfRow:row]))
    {
      return row;
    }
  }
  return -1;
}

- (BOOL)canChoose:(NSInteger)row
{
  return row >= 0 && row < static_cast<NSInteger>(_rows.count) && !_rows[row].separatorItem && _rows[row].enabled;
}

- (NSMenuItem*)highlightedItem
{
  return [self canChoose:_highlighted] ? _rows[_highlighted] : nil;
}

- (void)setHighlighted:(NSInteger)highlighted
{
  _highlighted = highlighted;
  self.needsDisplay = YES;
}

- (void)scrollBy:(CGFloat)delta
{
  const CGFloat hidden = std::max<CGFloat>(0, [self contentHeight] - self.bounds.size.height);
  _scroll = std::clamp<CGFloat>(_scroll + delta, 0, hidden);
  self.needsDisplay = YES;
}

- (void)revealRow:(NSInteger)row
{
  const NSRect rect = [self rectOfRow:row];
  if (NSMinY(rect) < kPadding)
  {
    [self scrollBy:NSMinY(rect) - kPadding];
  }
  else if (NSMaxY(rect) > self.bounds.size.height - kPadding)
  {
    [self scrollBy:NSMaxY(rect) - self.bounds.size.height + kPadding];
  }
}

- (void)revealCheckedRow
{
  for (NSInteger row = 0; row < static_cast<NSInteger>(_rows.count); ++row)
  {
    if (_rows[row].state == NSControlStateValueOn)
    {
      [self revealRow:row];
      return;
    }
  }
}

- (void)moveHighlightBy:(NSInteger)step
{
  const NSInteger count = _rows.count;
  NSInteger row = _highlighted < 0 && step < 0 ? count : _highlighted;
  do
  {
    row += step;
  } while (row >= 0 && row < count && ![self canChoose:row]);
  if (row >= 0 && row < count)
  {
    self.highlighted = row;
    [self revealRow:row];
  }
}

- (void)drawRect:(NSRect)dirty
{
  NSBezierPath* shape = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds, 0.5, 0.5) xRadius:6 yRadius:6];
  [NSColor.controlBackgroundColor setFill];
  [shape fill];
  [NSColor.tertiaryLabelColor setStroke];
  [shape stroke];
  [NSBezierPath clipRect:NSInsetRect(self.bounds, 1, 1)];

  for (NSInteger row = 0; row < static_cast<NSInteger>(_rows.count); ++row)
  {
    const NSRect rect = [self rectOfRow:row];
    if (!NSIntersectsRect(rect, self.bounds))
    {
      continue;
    }
    NSMenuItem* item = _rows[row];
    if (item.separatorItem)
    {
      [NSColor.separatorColor setFill];
      NSRectFillUsingOperation(NSMakeRect(10, NSMidY(rect) - 0.5, rect.size.width - 20, 1), NSCompositingOperationSourceOver);
      continue;
    }

    const BOOL highlighted = row == _highlighted && item.enabled;
    if (highlighted)
    {
      [NSColor.selectedContentBackgroundColor setFill];
      [[NSBezierPath bezierPathWithRoundedRect:NSInsetRect(rect, kPadding, 0) xRadius:4 yRadius:4] fill];
    }
    const auto draw = [&](NSAttributedString* text, CGFloat x) {
      [text drawAtPoint:NSMakePoint(x, std::floor(NSMidY(rect) - text.size.height / 2))];
    };
    const auto symbol = [&](NSString* text) {
      NSColor* color = highlighted ? NSColor.selectedMenuItemTextColor
                     : item.enabled ? NSColor.labelColor
                                    : NSColor.disabledControlTextColor;
      return [[NSAttributedString alloc] initWithString:text
                                             attributes:@{NSFontAttributeName: self->_font, NSForegroundColorAttributeName: color}];
    };
    if (item.state != NSControlStateValueOff)
    {
      draw(symbol(item.state == NSControlStateValueOn ? @"✓" : @"–"), 8);
    }
    CGFloat x = kTitleInset + item.indentationLevel * 10;
    if (item.image)
    {
      [item.image drawInRect:NSMakeRect(x, NSMidY(rect) - kIconSize / 2, kIconSize, kIconSize)
                    fromRect:NSZeroRect
                   operation:NSCompositingOperationSourceOver
                    fraction:item.enabled ? 1.0 : 0.4
              respectFlipped:YES
                       hints:nil];
      x += kIconSize + 4;
    }
    draw([self titleOf:item enabled:item.enabled highlighted:highlighted], x);
    if (item.hasSubmenu)
    {
      draw(symbol(@"›"), NSMaxX(rect) - kArrowWidth + 4);
    }
  }
}

@end

// Covers the window while a menu is open and takes all of its input.
@interface HkpEditorMenuView : NSView
@property(nonatomic, readonly) BOOL finished;
@property(nonatomic, readonly) NSMenuItem* chosen;
- (void)openMenu:(NSMenu*)menu at:(NSRect)anchor skipFirst:(BOOL)skipFirst pointer:(NSPoint)pointer;
- (void)handleEvent:(NSEvent*)event;
- (void)finishWith:(NSMenuItem*)item;
- (void)closeFrom:(NSUInteger)depth;
@end

@implementation HkpEditorMenuView
{
  NSMutableArray<HkpEditorMenuPanel*>* _panels; // the menu and its open submenus
  NSPoint _openedAt;
  BOOL _releaseChooses;
}

- (BOOL)isFlipped
{
  return YES;
}

- (void)openMenu:(NSMenu*)menu at:(NSRect)anchor skipFirst:(BOOL)skipFirst pointer:(NSPoint)pointer
{
  _panels = [NSMutableArray array];
  _openedAt = pointer;
  [self addPanelFor:menu skipFirst:skipFirst minWidth:anchor.size.width origin:NSMakePoint(NSMinX(anchor), NSMaxY(anchor))];
}

- (void)addPanelFor:(NSMenu*)menu skipFirst:(BOOL)skipFirst minWidth:(CGFloat)minWidth origin:(NSPoint)origin
{
  id<NSMenuDelegate> delegate = menu.delegate;
  if ([delegate respondsToSelector:@selector(menuNeedsUpdate:)])
  {
    [delegate menuNeedsUpdate:menu];
  }
  [menu update];
  if ([delegate respondsToSelector:@selector(menuWillOpen:)])
  {
    [delegate menuWillOpen:menu];
  }

  HkpEditorMenuPanel* panel = [[HkpEditorMenuPanel alloc] initWithMenu:menu skipFirst:skipFirst minWidth:minWidth];
  // Moved as far as it takes to fit, and scrolled if it still does not.
  const NSSize room = self.bounds.size;
  NSRect frame = panel.frame;
  frame.size.width = std::min(frame.size.width, room.width);
  frame.size.height = std::min(frame.size.height, room.height);
  frame.origin.x = std::clamp<CGFloat>(std::floor(origin.x), 0, room.width - frame.size.width);
  frame.origin.y = std::clamp<CGFloat>(std::floor(origin.y), 0, room.height - frame.size.height);
  panel.frame = frame;
  [panel revealCheckedRow];
  [self addSubview:panel];
  [_panels addObject:panel];
}

- (void)closeFrom:(NSUInteger)depth
{
  while (_panels.count > depth)
  {
    HkpEditorMenuPanel* panel = _panels.lastObject;
    [_panels removeLastObject];
    [panel removeFromSuperview];
    id<NSMenuDelegate> delegate = panel.shownMenu.delegate;
    if ([delegate respondsToSelector:@selector(menuDidClose:)])
    {
      [delegate menuDidClose:panel.shownMenu];
    }
  }
}

- (void)finishWith:(NSMenuItem*)item
{
  if (_finished)
  {
    return;
  }
  _finished = YES;
  _chosen = item;
  // Whoever waits for this is waiting for an event.
  [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                      location:NSZeroPoint
                                 modifierFlags:0
                                     timestamp:0
                                  windowNumber:0
                                       context:nil
                                       subtype:0
                                         data1:0
                                         data2:0]
           atStart:YES];
}

// The innermost menu at a point, or NSNotFound.
- (NSUInteger)depthAt:(NSPoint)point
{
  for (NSUInteger i = _panels.count; i-- > 0;)
  {
    if (NSPointInRect(point, _panels[i].frame))
    {
      return i;
    }
  }
  return NSNotFound;
}

- (void)highlightAt:(NSPoint)point
{
  const NSUInteger depth = [self depthAt:point];
  if (depth == NSNotFound)
  {
    if (!_panels.lastObject.highlightedItem.hasSubmenu)
    {
      _panels.lastObject.highlighted = -1;
    }
    return;
  }
  HkpEditorMenuPanel* panel = _panels[depth];
  const NSInteger row = [panel rowAt:[panel convertPoint:point fromView:self]];
  if (row != panel.highlighted)
  {
    [self closeFrom:depth + 1];
    panel.highlighted = row;
  }
}

- (void)openSubmenu
{
  HkpEditorMenuPanel* panel = _panels.lastObject;
  NSMenuItem* item = panel.highlightedItem;
  if (!item.hasSubmenu)
  {
    return;
  }
  const NSRect row = [self convertRect:[panel rectOfRow:panel.highlighted] fromView:panel];
  [self addPanelFor:item.submenu skipFirst:NO minWidth:0 origin:NSMakePoint(NSMaxX(row) - 4, NSMinY(row) - kPadding)];
}

- (void)chooseHighlighted
{
  NSMenuItem* item = _panels.lastObject.highlightedItem;
  if (item.hasSubmenu)
  {
    [self openSubmenu];
  }
  else if (item)
  {
    [self finishWith:item];
  }
}

- (void)handleKey:(unsigned short)key
{
  HkpEditorMenuPanel* panel = _panels.lastObject;
  switch (key)
  {
    case kKeyDown:
      [panel moveHighlightBy:1];
      break;
    case kKeyUp:
      [panel moveHighlightBy:-1];
      break;
    case kKeyRight:
      [self openSubmenu];
      break;
    case kKeyLeft:
      [self closeFrom:std::max<NSUInteger>(1, _panels.count - 1)];
      break;
    case kKeyReturn:
    case kKeyEnter:
    case kKeySpace:
      [self chooseHighlighted];
      break;
    case kKeyEscape:
      [self finishWith:nil];
      break;
    default:
      break;
  }
}

- (void)handleEvent:(NSEvent*)event
{
  if (_finished)
  {
    return;
  }
  if (event.type == NSEventTypeKeyDown)
  {
    [self handleKey:event.keyCode];
    return;
  }
  if (event.type == NSEventTypeKeyUp)
  {
    return;
  }

  const NSPoint point = [self convertPoint:event.locationInWindow fromView:nil];
  switch (event.type)
  {
    case NSEventTypeLeftMouseDown:
    case NSEventTypeRightMouseDown:
      _releaseChooses = YES;
      if ([self depthAt:point] == NSNotFound)
      {
        [self finishWith:nil];
        return;
      }
      [self highlightAt:point];
      break;
    case NSEventTypeMouseMoved:
      [self highlightAt:point];
      break;
    case NSEventTypeLeftMouseDragged:
    case NSEventTypeRightMouseDragged:
      if (std::hypot(point.x - _openedAt.x, point.y - _openedAt.y) > kDragThreshold)
      {
        _releaseChooses = YES;
      }
      if (_releaseChooses)
      {
        [self highlightAt:point];
      }
      break;
    case NSEventTypeLeftMouseUp:
    case NSEventTypeRightMouseUp:
    {
      const NSUInteger depth = [self depthAt:point];
      if (_releaseChooses && depth != NSNotFound)
      {
        [self highlightAt:point];
        // Released on the item whose submenu is already open: nothing to do.
        if (depth + 1 == _panels.count)
        {
          [self chooseHighlighted];
        }
      }
      break;
    }
    default:
      break;
  }
}

// Scrolls the innermost menu: an injected event does not say where it happened.
- (void)scrollWheel:(NSEvent*)event
{
  [_panels.lastObject scrollBy:-event.scrollingDeltaY];
}

@end

@interface HkpEditorWindow : NSWindow
// Shows a menu below |anchor|, a rectangle in |view|, and returns when it is
// closed. YES when an item was chosen, whose action has been sent by then.
- (BOOL)runMenu:(NSMenu*)menu below:(NSRect)anchor of:(NSView*)view skipFirst:(BOOL)skipFirst;
@end

@implementation HkpEditorWindow
{
  HkpEditorMenuView* _menuView;
}

- (BOOL)runMenu:(NSMenu*)menu below:(NSRect)anchor of:(NSView*)view skipFirst:(BOOL)skipFirst
{
  if (!menu || _menuView || !self.visible)
  {
    return NO;
  }
  // The editor may be closed while its menu is open.
  __attribute__((objc_precise_lifetime)) HkpEditorWindow* window = self;
  __attribute__((objc_precise_lifetime)) NSView* owner = view;

  HkpEditorMenuView* menuView = [[HkpEditorMenuView alloc] initWithFrame:self.contentView.bounds];
  menuView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  [self.contentView addSubview:menuView positioned:NSWindowAbove relativeTo:nil];
  _menuView = menuView;

  NSEvent* current = NSApp.currentEvent;
  const NSPoint pointer = current.windowNumber == self.windowNumber ? current.locationInWindow : NSZeroPoint;
  [menuView openMenu:menu
                  at:[menuView convertRect:[owner convertRect:anchor toView:nil] fromView:nil]
           skipFirst:skipFirst
             pointer:[menuView convertPoint:pointer fromView:nil]];

  // Stopping the app ends its own loop only, which waits for this one to return.
  const BOOL appRuns = NSApp.running;
  while (!menuView.finished && NSApp.running == appRuns)
  {
    @autoreleasepool
    {
      NSEvent* event = [NSApp nextEventMatchingMask:NSEventMaskAny
                                          untilDate:NSDate.distantFuture
                                             inMode:NSEventTrackingRunLoopMode
                                            dequeue:YES];
      // Keys sent to a window go to the key window otherwise, which this is not.
      if (event && event.windowNumber == window.windowNumber)
      {
        [window sendEvent:event];
      }
      else if (event)
      {
        [NSApp sendEvent:event];
      }
    }
  }

  [menuView closeFrom:0];
  [menuView removeFromSuperview];
  _menuView = nil;

  NSMenuItem* item = menuView.chosen;
  if (!item)
  {
    return NO;
  }
  [item.menu performActionForItemAtIndex:[item.menu indexOfItem:item]];
  return YES;
}

- (void)sendEvent:(NSEvent*)event
{
  if (_menuView)
  {
    [_menuView handleEvent:event];
    return;
  }
  [super sendEvent:event];
}

- (void)close
{
  [_menuView finishWith:nil];
  [super close];
}

@end

namespace hkp::plugin {

namespace {

HkpEditorWindow* editorWindowOf(NSView* view)
{
  NSWindow* window = view.window;
  return [window isKindOfClass:[HkpEditorWindow class]] ? static_cast<HkpEditorWindow*>(window) : nil;
}

// Puts an implementation in front of a method and returns the one it had.
IMP replaceMethod(Class cls, SEL selector, id block)
{
  Method method = class_getInstanceMethod(cls, selector);
  IMP original = method_getImplementation(method);
  class_replaceMethod(cls, selector, imp_implementationWithBlock(block), method_getTypeEncoding(method));
  return original;
}

void runPopUp(HkpEditorWindow* window, NSPopUpButtonCell* cell, NSRect frame, NSView* view)
{
  [NSNotificationCenter.defaultCenter postNotificationName:NSPopUpButtonCellWillPopUpNotification object:cell];
  if ([view isKindOfClass:[NSPopUpButton class]])
  {
    [NSNotificationCenter.defaultCenter postNotificationName:NSPopUpButtonWillPopUpNotification object:view];
  }
  // The first item of a pull-down button is the button's own title.
  [window runMenu:cell.menu below:frame of:view skipFirst:cell.pullsDown && cell.usesItemFromMenu];
}

// AppKit has no way to say where a menu opens other than on a screen, so the
// methods that open one are replaced. Views in any other window get the original.
void redirectMenus()
{
  static IMP trackMouse = nullptr;
  static IMP performClick = nullptr;
  static IMP popUpPositioning = nullptr;
  static IMP popUpContext = nullptr;
  static IMP popUpContextFont = nullptr;
  static IMP rightMouseDown = nullptr;

  static dispatch_once_t once;
  dispatch_once(&once, ^{
    const SEL trackMouseSel = @selector(trackMouse:inRect:ofView:untilMouseUp:);
    trackMouse = replaceMethod([NSPopUpButtonCell class], trackMouseSel,
      ^BOOL(NSPopUpButtonCell* cell, NSEvent* event, NSRect frame, NSView* view, BOOL untilMouseUp) {
        if (HkpEditorWindow* window = editorWindowOf(view))
        {
          runPopUp(window, cell, frame, view);
          return YES;
        }
        return reinterpret_cast<BOOL (*)(id, SEL, NSEvent*, NSRect, NSView*, BOOL)>(trackMouse)(
          cell, trackMouseSel, event, frame, view, untilMouseUp);
      });

    const SEL performClickSel = @selector(performClickWithFrame:inView:);
    performClick = replaceMethod([NSPopUpButtonCell class], performClickSel,
      ^(NSPopUpButtonCell* cell, NSRect frame, NSView* view) {
        if (HkpEditorWindow* window = editorWindowOf(view))
        {
          runPopUp(window, cell, frame, view);
          return;
        }
        reinterpret_cast<void (*)(id, SEL, NSRect, NSView*)>(performClick)(cell, performClickSel, frame, view);
      });

    const SEL positioningSel = @selector(popUpMenuPositioningItem:atLocation:inView:);
    popUpPositioning = replaceMethod([NSMenu class], positioningSel,
      ^BOOL(NSMenu* menu, NSMenuItem* item, NSPoint location, NSView* view) {
        if (HkpEditorWindow* window = editorWindowOf(view))
        {
          return [window runMenu:menu below:NSMakeRect(location.x, location.y, 0, 0) of:view skipFirst:NO];
        }
        return reinterpret_cast<BOOL (*)(id, SEL, NSMenuItem*, NSPoint, NSView*)>(popUpPositioning)(
          menu, positioningSel, item, location, view);
      });

    const auto runAtEvent = ^(HkpEditorWindow* window, NSMenu* menu, NSEvent* event, NSView* view) {
      const NSPoint location = [view convertPoint:event.locationInWindow fromView:nil];
      [window runMenu:menu below:NSMakeRect(location.x, location.y, 0, 0) of:view skipFirst:NO];
    };

    Class menuClass = object_getClass([NSMenu class]);
    const SEL contextSel = @selector(popUpContextMenu:withEvent:forView:);
    popUpContext = replaceMethod(menuClass, contextSel, ^(Class cls, NSMenu* menu, NSEvent* event, NSView* view) {
      if (HkpEditorWindow* window = editorWindowOf(view))
      {
        runAtEvent(window, menu, event, view);
        return;
      }
      reinterpret_cast<void (*)(id, SEL, NSMenu*, NSEvent*, NSView*)>(popUpContext)(cls, contextSel, menu, event, view);
    });

    const SEL contextFontSel = @selector(popUpContextMenu:withEvent:forView:withFont:);
    popUpContextFont = replaceMethod(menuClass, contextFontSel,
      ^(Class cls, NSMenu* menu, NSEvent* event, NSView* view, NSFont* font) {
        if (HkpEditorWindow* window = editorWindowOf(view))
        {
          runAtEvent(window, menu, event, view);
          return;
        }
        reinterpret_cast<void (*)(id, SEL, NSMenu*, NSEvent*, NSView*, NSFont*)>(popUpContextFont)(
          cls, contextFontSel, menu, event, view, font);
      });

    // A view's own context menu does not come through the methods above.
    const SEL rightMouseDownSel = @selector(rightMouseDown:);
    rightMouseDown = replaceMethod([NSView class], rightMouseDownSel, ^(NSView* view, NSEvent* event) {
      HkpEditorWindow* window = editorWindowOf(view);
      if (NSMenu* menu = window ? [view menuForEvent:event] : nil)
      {
        [view willOpenMenu:menu withEvent:event];
        runAtEvent(window, menu, event, view);
        [view didCloseMenu:menu withEvent:event];
        return;
      }
      reinterpret_cast<void (*)(id, SEL, NSEvent*)>(rightMouseDown)(view, rightMouseDownSel, event);
    });
  });
}

} // namespace

NSWindow* makeEditorWindow(NSRect frame)
{
  redirectMenus();
  return [[HkpEditorWindow alloc] initWithContentRect:frame
                                            styleMask:NSWindowStyleMaskBorderless
                                              backing:NSBackingStoreBuffered
                                                defer:NO];
}

} // namespace hkp::plugin
