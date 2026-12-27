// CallAudioCatch.h — AVAudioEngine reports a hardware change mid-call as an Objective-C exception, which Swift can't
// catch and which would end the app (Dec 27 2026, CallAudioEngine.swift).
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface CallAudioCatch : NSObject
/// Runs the block; NO when it threw.
+ (BOOL)run:(void (NS_NOESCAPE ^)(void))block NS_SWIFT_NAME(run(_:));
@end

NS_ASSUME_NONNULL_END
