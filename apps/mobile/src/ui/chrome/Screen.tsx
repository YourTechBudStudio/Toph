import type { ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { gutter } from '../theme';
import { Backdrop } from './Backdrop';
import { useScreenBodyPadding } from './useScreenBodyPadding';

/**
 * The screen frame: canvas, nebula backdrop, an optional fixed header, and a scrolling body on the
 * gutter that clears the system bars. Taps reach buttons while the keyboard is up.
 *
 * With `scroll={false}` the body does not scroll: its child is a list that owns vertical scrolling
 * and applies `useScreenBodyPadding` and the same keyboard behavior itself.
 */
export function Screen({
  children,
  header,
  scroll = true,
}: {
  children: ReactNode;
  header?: ReactNode;
  scroll?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const bodyPadding = useScreenBodyPadding({ hasHeader: header !== undefined });

  return (
    <View className="flex-1 bg-canvas">
      <Backdrop />
      {header === undefined ? null : (
        <View style={{ paddingHorizontal: gutter - 4, paddingTop: insets.top + 6 }}>{header}</View>
      )}
      {scroll ? (
        <ScrollView
          contentContainerStyle={bodyPadding}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {children}
        </ScrollView>
      ) : (
        <View className="flex-1">{children}</View>
      )}
    </View>
  );
}
