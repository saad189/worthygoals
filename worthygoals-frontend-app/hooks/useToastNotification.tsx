import React, { createContext, useContext, useState, ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Snackbar } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Text from '@/components/ui/Text';
import { useAppTheme } from './useAppTheme';

// 🟢 Create Context
interface ToastContextType {
    showInfoMessage: (msg: string) => void;
    showSuccessMessage: (msg: string) => void;
    showErrorMessage: (msg: string) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

// 🟠 Toast Provider Component
export const ToastProvider = ({ children }: { children: ReactNode }) => {
    const { colors, radius, space } = useAppTheme();
    const { top } = useSafeAreaInsets();

    const [visible, setVisible] = useState(false);
    const [message, setMessage] = useState('');
    const [isError, setIsError] = useState(false);

    const showToast = (msg: string, type: 'info' | 'success' | 'error' = 'info') => {
        setMessage(msg);
        setIsError(type === 'error');
        setVisible(true);
    };

    return (
        <ToastContext.Provider value={{
            showInfoMessage: (msg) => showToast(msg, 'info'),
            showSuccessMessage: (msg) => showToast(msg, 'success'),
            showErrorMessage: (msg) => showToast(msg, 'error'),
        }}>
            {children}

            {/* 🟢 Global Snackbar (Automatically renders). At the top, because
                screens keep their buttons at the bottom, and never touchable:
                at the bottom it took the first tap of the button under it. */}
            <View style={StyleSheet.absoluteFill} pointerEvents="none">
                <Snackbar
                    visible={visible}
                    onDismiss={() => setVisible(false)}
                    // Time to read the longer ones: about 17 characters a second.
                    duration={Math.max(3000, message.length * 60)}
                    wrapperStyle={{ top, bottom: 'auto' }}
                    style={{
                        backgroundColor: isError ? colors.dangerColor : colors.text,
                        borderRadius: radius.md,
                        marginHorizontal: space['4'],
                        alignItems: 'center',
                    }}
                    accessibilityLiveRegion="polite"
                >
                    {/* Capped like a title: at twice the size an email address
                        doesn't fit on a line, and the page below is covered. */}
                    <Text color={isError ? 'textWhite' : 'textOnInk'} maxFontSizeMultiplier={1.5}>
                        {message}
                    </Text>
                </Snackbar>
            </View>
        </ToastContext.Provider>
    );
};

// 🟢 Custom Hook for Using Toast
export const useToast = () => {
    const context = useContext(ToastContext);
    if (!context) {
        throw new Error('useToast must be used within a ToastProvider');
    }
    return context;
};
