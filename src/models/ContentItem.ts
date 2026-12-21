export type ContentItem =
  | {
      id: string;
      type: 'text';
      content: string;
      createdAt: Date;
    }
  | {
      id: string;
      type: 'image';
      content: string;
      mediaFile: string;
      createdAt: Date;
    };
