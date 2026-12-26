export const formatErrorMessage = (error: any): string => {
    let errorMessage = 'Something went wrong. Try again.';

    // The server's text for a crash is "Internal Server Error".
    if (error.response?.status === 500) return errorMessage;

    if (error.response && error.response.data) {
        const message = error.response.data.message;
        if (Array.isArray(message)) {
            errorMessage = message.join(', ');
        } else if (typeof message === 'string') {
            errorMessage = message;
        }
    }
    else {
        errorMessage = error.message;
    }

    return errorMessage;
};
