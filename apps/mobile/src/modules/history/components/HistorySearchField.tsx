import { Search, X } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';

import { cn, colors } from '../../../ui';

/** The search box above the history rows; it matches polished and raw text. */
export function HistorySearchField({
  value,
  onChangeText,
}: {
  value: string;
  onChangeText: (next: string) => void;
}) {
  const [focused, setFocused] = useState(false);

  return (
    <View
      className={cn(
        'mb-3 h-11 flex-row items-center gap-2.5 rounded-tile border bg-black/15 px-4',
        focused ? 'border-spark/60' : 'border-line-strong',
      )}
    >
      <Search color={colors.textTertiary} size={17} strokeWidth={1.8} />
      <TextInput
        accessibilityLabel="Search dictations"
        autoCapitalize="none"
        autoCorrect={false}
        className="flex-1 font-body text-base text-text-primary"
        cursorColor={colors.spark}
        onBlur={() => setFocused(false)}
        onChangeText={onChangeText}
        onFocus={() => setFocused(true)}
        placeholder="Search dictations"
        placeholderTextColor={colors.textTertiary}
        returnKeyType="search"
        selectionColor={colors.spark}
        value={value}
      />
      {value.length === 0 ? null : (
        <Pressable
          accessibilityLabel="Clear search"
          accessibilityRole="button"
          hitSlop={10}
          onPress={() => onChangeText('')}
        >
          <X color={colors.textTertiary} size={17} strokeWidth={1.8} />
        </Pressable>
      )}
    </View>
  );
}
