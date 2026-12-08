import type { ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { gutter } from '../theme';

/**
 * The padding of a screen's scrolling content: the gutter, and room to clear the system bars (or
 * the fixed header). Scroll containers apply it to their content so it scrolls under the bars.
 */
export function useScreenBodyPadding({ hasHeader }: { hasHeader: boolean }): ViewStyle {
  const insets = useSafeAreaInsets();
  return {
    paddingHorizontal: gutter,
    paddingTop: hasHeader ? 12 : insets.top + 12,
    paddingBottom: insets.bottom + 48,
  };
}
