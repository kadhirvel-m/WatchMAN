import { Component, type ErrorInfo, type ReactNode } from 'react';
import { StyleSheet, Text, View, Pressable } from 'react-native';

import { i18n } from '@/i18n';
import { reportError } from '@/telemetry/errorReporter';

type Props = { children: ReactNode; fallback?: (reset: () => void) => ReactNode; where?: string };
type State = { error: Error | null };

/**
 * Catches render errors in a subtree, reports them (scrubbed) and shows a
 * recoverable fallback. Uses i18n directly because hooks are not available here.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    reportError(error, { where: this.props.where ?? 'boundary', component_stack: info.componentStack?.slice(0, 1500) ?? null });
  }

  reset = () => this.setState({ error: null });

  override render() {
    if (!this.state.error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(this.reset);
    return (
      <View style={styles.box} accessibilityRole="alert">
        <Text style={styles.title}>{i18n.t('errors.boundaryTitle')}</Text>
        <Text style={styles.body}>{i18n.t('errors.boundaryBody')}</Text>
        <Pressable accessibilityRole="button" onPress={this.reset} style={styles.btn}>
          <Text style={styles.btnText}>{i18n.t('common.retry')}</Text>
        </Pressable>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  box: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12, backgroundColor: '#0B0F14' },
  title: { color: '#F3F4F6', fontSize: 20, fontWeight: '700', textAlign: 'center' },
  body: { color: '#A7B0BC', fontSize: 16, textAlign: 'center' },
  btn: { minHeight: 44, minWidth: 120, borderRadius: 10, backgroundColor: '#E0B85A', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  btnText: { color: '#1A1306', fontWeight: '700', fontSize: 16 },
});
