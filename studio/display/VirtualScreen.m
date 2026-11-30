// The Mac Studio has no monitor, so macOS gives it one fixed 1920x1080 screen. Shown in the app's
// left pane that is small to read, and over Wi-Fi it is a lot of pixels to send. This makes a
// display in software at a size of our choosing (1280x720 by default, like the VM's 1280x800), makes
// it the main display and mirrors the fixed screen onto it, so Screen Sharing sends that size.
// It uses CoreGraphics' virtual display classes (not public API; the same ones DeskPad and BetterDisplay
// use). The display lives only while this runs: stop it and macOS goes back to the fixed screen.
//   VirtualScreen [width height]      (run by launchd: com.glasshouse.display)
#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>

@interface CGVirtualDisplayDescriptor : NSObject
@property (retain, nonatomic) dispatch_queue_t queue;
@property (retain, nonatomic) NSString *name;
@property (nonatomic) unsigned int maxPixelsWide;
@property (nonatomic) unsigned int maxPixelsHigh;
@property (nonatomic) CGSize sizeInMillimeters;
@property (nonatomic) unsigned int productID;
@property (nonatomic) unsigned int vendorID;
@property (nonatomic) unsigned int serialNum;
@property (copy, nonatomic) void (^terminationHandler)(id, id);
@end
@interface CGVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(unsigned int)width height:(unsigned int)height refreshRate:(double)refreshRate;
@end
@interface CGVirtualDisplaySettings : NSObject
@property (retain, nonatomic) NSArray *modes;
@property (nonatomic) unsigned int hiDPI;
@end
@interface CGVirtualDisplay : NSObject
- (instancetype)initWithDescriptor:(CGVirtualDisplayDescriptor *)descriptor;
- (BOOL)applySettings:(CGVirtualDisplaySettings *)settings;
@property (readonly, nonatomic) unsigned int displayID;
@end

static void say(NSString *s) { printf("%s %s\n", [[[NSDate date] description] UTF8String], s.UTF8String); fflush(stdout); }

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    unsigned int w = argc > 2 ? (unsigned)atoi(argv[1]) : 1280, h = argc > 2 ? (unsigned)atoi(argv[2]) : 720;
    if (!NSClassFromString(@"CGVirtualDisplay")) { say(@"this macOS has no CGVirtualDisplay"); return 1; }
    CGVirtualDisplayDescriptor *d = [[CGVirtualDisplayDescriptor alloc] init];
    d.queue = dispatch_get_main_queue();
    d.name = @"Glass House screen";
    d.maxPixelsWide = w; d.maxPixelsHigh = h;
    // about a 24-inch screen's size, so macOS picks ordinary (not tiny or huge) text
    d.sizeInMillimeters = CGSizeMake(w * 0.42, h * 0.42);
    // a new serial each start: macOS can keep an ended display's entry for a while, and a new one with the
    // same identity was then refused (26 Nov)
    d.vendorID = 0x6767; d.productID = 0x4748; d.serialNum = (unsigned int)arc4random_uniform(1000000) + 1;
    d.terminationHandler = ^(id a, id b) { say(@"the virtual display was ended by macOS"); exit(2); };
    CGVirtualDisplay *display = [[CGVirtualDisplay alloc] initWithDescriptor:d];
    if (!display) { say(@"could not make the virtual display"); return 1; }
    CGVirtualDisplaySettings *s = [[CGVirtualDisplaySettings alloc] init];
    s.hiDPI = 0; // one pixel a point: the fewest pixels to send
    s.modes = @[[[CGVirtualDisplayMode alloc] initWithWidth:w height:h refreshRate:60]];
    if (![display applySettings:s]) { say(@"macOS refused the display's settings"); return 1; }
    CGDirectDisplayID vid = display.displayID;
    say([NSString stringWithFormat:@"virtual display %u at %ux%u", vid, w, h]);

    // let it come up, then make it the one screen: every other display mirrors it
    [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:2]];
    CGDirectDisplayID ids[16]; uint32_t n = 0;
    CGGetOnlineDisplayList(16, ids, &n);
    CGDisplayConfigRef cfg;
    CGBeginDisplayConfiguration(&cfg);
    CGConfigureDisplayOrigin(cfg, vid, 0, 0);
    for (uint32_t i = 0; i < n; i++) if (ids[i] != vid) CGConfigureDisplayMirrorOfDisplay(cfg, ids[i], vid);
    CGError e = CGCompleteDisplayConfiguration(cfg, kCGConfigureForSession);
    say([NSString stringWithFormat:@"mirroring %u other display(s) onto it: %s; main is now %u (%zux%zu)", n - 1,
         e == kCGErrorSuccess ? "done" : "failed", CGMainDisplayID(), CGDisplayPixelsWide(CGMainDisplayID()), CGDisplayPixelsHigh(CGMainDisplayID())]);
    // Restarting Screen Sharing (26 Nov, 17:07) put macOS's own fixed screen back and took this display
    // offline while this kept running. Check every few seconds; if it is gone, end, and launchd starts a
    // fresh one, which the fixed screen then mirrors.
    [NSTimer scheduledTimerWithTimeInterval:5 repeats:YES block:^(NSTimer *t) {
      CGDirectDisplayID on[16]; uint32_t m = 0;
      CGGetOnlineDisplayList(16, on, &m);
      BOOL online = NO;
      for (uint32_t i = 0; i < m; i++) if (on[i] == vid) online = YES;
      // (not CGMainDisplayID: on this Mac it can keep naming an ended display, 26 Nov)
      if (!online || !CGDisplayIsActive(vid)) {
        say([NSString stringWithFormat:@"the virtual display went away (online %d): starting again", online]);
        exit(3);
      }
    }];
    [[NSRunLoop mainRunLoop] run]; // the display exists for as long as this process does
  }
  return 0;
}
