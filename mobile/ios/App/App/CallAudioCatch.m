#import "CallAudioCatch.h"

@implementation CallAudioCatch

+ (BOOL)run:(void (NS_NOESCAPE ^)(void))block {
    @try {
        block();
        return YES;
    } @catch (NSException *exception) {
        return NO;
    }
}

@end
