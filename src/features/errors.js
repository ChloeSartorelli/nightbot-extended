// Commands throw this for missing or invalid input. The bot then replies with the usage line.
export class InvalidUsageError extends Error {
    constructor() {
        super('Invalid usage.');
        this.name = 'InvalidUsageError';
    }
}
