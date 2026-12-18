type CommandResponse = string | ((user: string) => string);

type Command = {
    response: CommandResponse;
};

export const commands: Record<string, Command> = {
    website: {
        response: 'example.com',
    },


}