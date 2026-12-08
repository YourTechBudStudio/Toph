import { FlashList, type ListRenderItemInfo } from '@shopify/flash-list';
import { useCallback, type ReactElement } from 'react';
import { Text, View } from 'react-native';

import { cn, FadeIn, SectionLabel, useScreenBodyPadding } from '../../../ui';
import type { Dictation } from '../state/dictation-view';
import { loadMore, setSearchQuery, useHistory } from '../state/history';
import { useNow } from '../state/now';
import { DictationRow } from './DictationRow';
import { HistorySearchField } from './HistorySearchField';

/**
 * Every saved dictation from the app and the keyboard, newest first, as the screen's own
 * virtualized scroll container: `header` scrolls above the "Recent" section and its search, and
 * pages load as the end nears. Render it as the only child of `<Screen scroll={false}>`.
 */
export function DictationHistoryList({ header }: { header: ReactElement }) {
  const { loaded, query, searching, dictations, totalCount, hasMore } = useHistory();
  const now = useNow();
  const padding = useScreenBodyPadding({ hasHeader: false });
  // The card closes only after the last page, so its bottom edge does not jump as pages load.
  const lastIndex = hasMore ? -1 : dictations.length - 1;

  const renderItem = useCallback(
    ({ item, index }: ListRenderItemInfo<Dictation>) => (
      // Each row draws its slice of one bordered card, so the card survives virtualization.
      <View
        className={cn(
          'overflow-hidden border-x border-line bg-white/3',
          index === 0 && 'rounded-t-card border-t',
          index === lastIndex && 'rounded-b-card border-b',
        )}
      >
        {index === 0 ? null : <View className="mx-5 h-px bg-line" />}
        <DictationRow dictation={item} now={now} />
      </View>
    ),
    [lastIndex, now],
  );

  // An element, not a component, so typing in the search box updates it in place and the
  // keyboard stays up.
  const listHeader = (
    <View>
      {header}
      <FadeIn index={2}>
        <View className="mt-10 flex-row items-baseline justify-between">
          <SectionLabel>Recent</SectionLabel>
          {loaded ? (
            <Text className="font-body text-xs text-text-tertiary">
              {totalCount} {searching ? 'matching' : 'saved'}
            </Text>
          ) : null}
        </View>
        <HistorySearchField onChangeText={setSearchQuery} value={query} />
      </FadeIn>
    </View>
  );

  return (
    <FlashList
      contentContainerStyle={padding}
      data={dictations}
      extraData={now}
      keyExtractor={(dictation) => dictation.id}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      // Like the scroll view it replaces: a new dictation appears at the top in place.
      maintainVisibleContentPosition={{ disabled: true }}
      ListEmptyComponent={
        // Until the first read settles, the header shows alone: no rows and no empty state.
        loaded ? <EmptyHistory searching={searching} /> : null
      }
      ListHeaderComponent={listHeader}
      onEndReached={() => void loadMore()}
      onEndReachedThreshold={0.5}
      renderItem={renderItem}
      showsVerticalScrollIndicator={false}
    />
  );
}

function EmptyHistory({ searching }: { searching: boolean }) {
  return (
    <View className="items-center rounded-card border border-dashed border-line-strong px-6 py-10">
      {searching ? (
        <>
          <Text className="font-display text-base text-text-primary">No matching dictations.</Text>
          <Text className="mt-1 text-center font-body text-sm text-text-tertiary">
            Try fewer words, or the start of one.
          </Text>
        </>
      ) : (
        <>
          <Text className="font-display text-base text-text-primary">Nothing here yet.</Text>
          <Text className="mt-1 text-center font-body text-sm text-text-tertiary">
            Say something brilliant. Or mediocre. I don't judge, I just transcribe.
          </Text>
        </>
      )}
    </View>
  );
}
