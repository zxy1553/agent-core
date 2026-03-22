/**
 * Tests for File Format & Modality Classification (Feature 55).
 *
 * Tests cover:
 * - detectModality() for all 6 modalities
 * - Helper functions (isTextFile, isBinaryFile, isDocumentFile, etc.)
 * - Edge cases (extensionless files, unknown extensions)
 * - Backward compatibility with existing isImageFile()
 */

import {
  detectModality,
  isTextFile,
  isBinaryFile,
  isDocumentFile,
  isAudioFile,
  isVideoFile,
  canInjectDirectly,
  isImageFile,
  Modality,
} from '../fileMedia';

// ---------------------------------------------------------------------------
// detectModality() - Core Classification
// ---------------------------------------------------------------------------

describe('detectModality', () => {
  describe('text modality', () => {
    it('classifies .txt as text', () => {
      expect(detectModality('file.txt')).toBe('text');
    });

    it('classifies .md as text', () => {
      expect(detectModality('README.md')).toBe('text');
    });

    it('classifies .json as text', () => {
      expect(detectModality('package.json')).toBe('text');
    });

    it('classifies .ts as text', () => {
      expect(detectModality('src/index.ts')).toBe('text');
    });

    it('classifies .tsx as text', () => {
      expect(detectModality('App.tsx')).toBe('text');
    });

    it('classifies .js as text', () => {
      expect(detectModality('script.js')).toBe('text');
    });

    it('classifies .py as text', () => {
      expect(detectModality('main.py')).toBe('text');
    });

    it('classifies .go as text', () => {
      expect(detectModality('server.go')).toBe('text');
    });

    it('classifies .rs as text', () => {
      expect(detectModality('lib.rs')).toBe('text');
    });

    it('classifies .java as text', () => {
      expect(detectModality('Main.java')).toBe('text');
    });

    it('classifies .c as text', () => {
      expect(detectModality('main.c')).toBe('text');
    });

    it('classifies .cpp as text', () => {
      expect(detectModality('utils.cpp')).toBe('text');
    });

    it('classifies .h as text', () => {
      expect(detectModality('header.h')).toBe('text');
    });

    it('classifies .sh as text', () => {
      expect(detectModality('script.sh')).toBe('text');
    });

    it('classifies .yaml as text', () => {
      expect(detectModality('config.yaml')).toBe('text');
    });

    it('classifies .yml as text', () => {
      expect(detectModality('docker-compose.yml')).toBe('text');
    });

    it('classifies .xml as text', () => {
      expect(detectModality('data.xml')).toBe('text');
    });

    it('classifies .html as text', () => {
      expect(detectModality('index.html')).toBe('text');
    });

    it('classifies .css as text', () => {
      expect(detectModality('styles.css')).toBe('text');
    });

    it('classifies .sql as text', () => {
      expect(detectModality('query.sql')).toBe('text');
    });

    it('classifies .csv as text', () => {
      expect(detectModality('data.csv')).toBe('text');
    });

    it('classifies .log as text', () => {
      expect(detectModality('app.log')).toBe('text');
    });

    it('classifies .env as text', () => {
      expect(detectModality('.env')).toBe('text');
    });

    it('classifies extensionless known filenames as text', () => {
      expect(detectModality('Makefile')).toBe('text');
      expect(detectModality('Dockerfile')).toBe('text');
      expect(detectModality('LICENSE')).toBe('text');
      expect(detectModality('README')).toBe('text');
    });

    it('classifies .gitignore as text', () => {
      expect(detectModality('.gitignore')).toBe('text');
    });

    it('classifies .dockerignore as text', () => {
      expect(detectModality('.dockerignore')).toBe('text');
    });

    it('classifies .editorconfig as text', () => {
      expect(detectModality('.editorconfig')).toBe('text');
    });
  });

  describe('image modality', () => {
    it('classifies .png as image', () => {
      expect(detectModality('photo.png')).toBe('image');
    });

    it('classifies .jpg as image', () => {
      expect(detectModality('photo.jpg')).toBe('image');
    });

    it('classifies .jpeg as image', () => {
      expect(detectModality('photo.jpeg')).toBe('image');
    });

    it('classifies .gif as image', () => {
      expect(detectModality('animation.gif')).toBe('image');
    });

    it('classifies .webp as image', () => {
      expect(detectModality('image.webp')).toBe('image');
    });

    it('classifies .svg as image', () => {
      expect(detectModality('icon.svg')).toBe('image');
    });

    it('classifies .bmp as image', () => {
      expect(detectModality('bitmap.bmp')).toBe('image');
    });

    it('classifies .ico as image', () => {
      expect(detectModality('favicon.ico')).toBe('image');
    });
  });

  describe('audio modality', () => {
    it('classifies .mp3 as audio', () => {
      expect(detectModality('song.mp3')).toBe('audio');
    });

    it('classifies .wav as audio', () => {
      expect(detectModality('recording.wav')).toBe('audio');
    });

    it('classifies .ogg as audio', () => {
      expect(detectModality('audio.ogg')).toBe('audio');
    });

    it('classifies .flac as audio', () => {
      expect(detectModality('lossless.flac')).toBe('audio');
    });

    it('classifies .m4a as audio', () => {
      expect(detectModality('podcast.m4a')).toBe('audio');
    });
  });

  describe('video modality', () => {
    it('classifies .mp4 as video', () => {
      expect(detectModality('clip.mp4')).toBe('video');
    });

    it('classifies .webm as video', () => {
      expect(detectModality('video.webm')).toBe('video');
    });

    it('classifies .avi as video', () => {
      expect(detectModality('movie.avi')).toBe('video');
    });

    it('classifies .mov as video', () => {
      expect(detectModality('recording.mov')).toBe('video');
    });
  });

  describe('document modality', () => {
    it('classifies .pdf as document', () => {
      expect(detectModality('report.pdf')).toBe('document');
    });

    it('classifies .docx as document', () => {
      expect(detectModality('document.docx')).toBe('document');
    });

    it('classifies .xlsx as document', () => {
      expect(detectModality('spreadsheet.xlsx')).toBe('document');
    });

    it('classifies .pptx as document', () => {
      expect(detectModality('presentation.pptx')).toBe('document');
    });
  });

  describe('binary modality', () => {
    it('classifies .exe as binary', () => {
      expect(detectModality('app.exe')).toBe('binary');
    });

    it('classifies .dll as binary', () => {
      expect(detectModality('library.dll')).toBe('binary');
    });

    it('classifies .so as binary', () => {
      expect(detectModality('libmodule.so')).toBe('binary');
    });

    it('classifies .dylib as binary', () => {
      expect(detectModality('libmodule.dylib')).toBe('binary');
    });

    it('classifies .wasm as binary', () => {
      expect(detectModality('module.wasm')).toBe('binary');
    });

    it('classifies .zip as binary', () => {
      expect(detectModality('archive.zip')).toBe('binary');
    });

    it('classifies .tar as binary', () => {
      expect(detectModality('backup.tar')).toBe('binary');
    });

    it('classifies .gz as binary', () => {
      expect(detectModality('file.gz')).toBe('binary');
    });

    it('classifies .7z as binary', () => {
      expect(detectModality('archive.7z')).toBe('binary');
    });

    it('classifies .rar as binary', () => {
      expect(detectModality('archive.rar')).toBe('binary');
    });

    it('classifies .bin as binary', () => {
      expect(detectModality('data.bin')).toBe('binary');
    });

    it('classifies .class as binary', () => {
      expect(detectModality('Main.class')).toBe('binary');
    });

    it('classifies .pyc as binary', () => {
      expect(detectModality('module.pyc')).toBe('binary');
    });

    it('classifies .o as binary', () => {
      expect(detectModality('object.o')).toBe('binary');
    });
  });

  describe('unknown extensions', () => {
    it('defaults unknown extension to binary', () => {
      expect(detectModality('file.unknownext')).toBe('binary');
    });

    it('defaults extensionless unknown filename to binary', () => {
      expect(detectModality('unknownfile')).toBe('binary');
    });
  });

  describe('case insensitivity', () => {
    it('handles uppercase extensions', () => {
      expect(detectModality('photo.PNG')).toBe('image');
      expect(detectModality('script.TS')).toBe('text');
      expect(detectModality('song.MP3')).toBe('audio');
      expect(detectModality('video.MP4')).toBe('video');
      expect(detectModality('report.PDF')).toBe('document');
      expect(detectModality('app.EXE')).toBe('binary');
    });

    it('handles mixed case extensions', () => {
      expect(detectModality('photo.Png')).toBe('image');
      expect(detectModality('script.Ts')).toBe('text');
    });
  });

  describe('path handling', () => {
    it('handles absolute paths', () => {
      expect(detectModality('/home/user/photo.png')).toBe('image');
      expect(detectModality('C:\\Users\\file.txt')).toBe('text');
    });

    it('handles relative paths', () => {
      expect(detectModality('./src/index.ts')).toBe('text');
      expect(detectModality('../images/logo.png')).toBe('image');
    });

    it('handles paths with multiple dots', () => {
      expect(detectModality('file.backup.ts')).toBe('text');
      expect(detectModality('photo.old.png')).toBe('image');
    });
  });
});

// ---------------------------------------------------------------------------
// Helper Functions
// ---------------------------------------------------------------------------

describe('isTextFile', () => {
  it('returns true for text files', () => {
    expect(isTextFile('script.ts')).toBe(true);
    expect(isTextFile('README.md')).toBe(true);
    expect(isTextFile('config.json')).toBe(true);
  });

  it('returns false for non-text files', () => {
    expect(isTextFile('photo.png')).toBe(false);
    expect(isTextFile('song.mp3')).toBe(false);
    expect(isTextFile('report.pdf')).toBe(false);
    expect(isTextFile('app.exe')).toBe(false);
  });
});

describe('isBinaryFile', () => {
  it('returns true for binary files', () => {
    expect(isBinaryFile('app.exe')).toBe(true);
    expect(isBinaryFile('archive.zip')).toBe(true);
    expect(isBinaryFile('module.wasm')).toBe(true);
  });

  it('returns true for unknown extensions (default to binary)', () => {
    expect(isBinaryFile('file.unknownext')).toBe(true);
  });

  it('returns false for non-binary files', () => {
    expect(isBinaryFile('script.ts')).toBe(false);
    expect(isBinaryFile('photo.png')).toBe(false);
    expect(isBinaryFile('report.pdf')).toBe(false);
  });
});

describe('isDocumentFile', () => {
  it('returns true for document files', () => {
    expect(isDocumentFile('report.pdf')).toBe(true);
    expect(isDocumentFile('document.docx')).toBe(true);
    expect(isDocumentFile('spreadsheet.xlsx')).toBe(true);
    expect(isDocumentFile('presentation.pptx')).toBe(true);
  });

  it('returns false for non-document files', () => {
    expect(isDocumentFile('script.ts')).toBe(false);
    expect(isDocumentFile('photo.png')).toBe(false);
    expect(isDocumentFile('app.exe')).toBe(false);
  });
});

describe('isAudioFile', () => {
  it('returns true for audio files', () => {
    expect(isAudioFile('song.mp3')).toBe(true);
    expect(isAudioFile('recording.wav')).toBe(true);
    expect(isAudioFile('audio.flac')).toBe(true);
  });

  it('returns false for non-audio files', () => {
    expect(isAudioFile('script.ts')).toBe(false);
    expect(isAudioFile('video.mp4')).toBe(false);
    expect(isAudioFile('photo.png')).toBe(false);
  });
});

describe('isVideoFile', () => {
  it('returns true for video files', () => {
    expect(isVideoFile('clip.mp4')).toBe(true);
    expect(isVideoFile('video.webm')).toBe(true);
    expect(isVideoFile('movie.avi')).toBe(true);
  });

  it('returns false for non-video files', () => {
    expect(isVideoFile('script.ts')).toBe(false);
    expect(isVideoFile('song.mp3')).toBe(false);
    expect(isVideoFile('photo.png')).toBe(false);
  });
});

describe('canInjectDirectly', () => {
  it('returns true for text files (LLM can process natively)', () => {
    expect(canInjectDirectly('script.ts')).toBe(true);
    expect(canInjectDirectly('README.md')).toBe(true);
    expect(canInjectDirectly('config.json')).toBe(true);
  });

  it('returns true for image files (LLM can process natively)', () => {
    expect(canInjectDirectly('photo.png')).toBe(true);
    expect(canInjectDirectly('icon.jpg')).toBe(true);
    expect(canInjectDirectly('logo.svg')).toBe(true);
  });

  it('returns false for audio files (require conversion)', () => {
    expect(canInjectDirectly('song.mp3')).toBe(false);
    expect(canInjectDirectly('recording.wav')).toBe(false);
  });

  it('returns false for video files (require conversion)', () => {
    expect(canInjectDirectly('clip.mp4')).toBe(false);
    expect(canInjectDirectly('video.webm')).toBe(false);
  });

  it('returns false for document files (require extraction)', () => {
    expect(canInjectDirectly('report.pdf')).toBe(false);
    expect(canInjectDirectly('document.docx')).toBe(false);
  });

  it('returns false for binary files (not directly usable)', () => {
    expect(canInjectDirectly('app.exe')).toBe(false);
    expect(canInjectDirectly('archive.zip')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Backward Compatibility
// ---------------------------------------------------------------------------

describe('isImageFile (backward compatibility)', () => {
  it('still works for supported image formats', () => {
    expect(isImageFile('photo.png')).toBe(true);
    expect(isImageFile('photo.jpg')).toBe(true);
    expect(isImageFile('photo.jpeg')).toBe(true);
    expect(isImageFile('animation.gif')).toBe(true);
    expect(isImageFile('image.webp')).toBe(true);
    expect(isImageFile('icon.svg')).toBe(true);
  });

  it('returns false for non-image files', () => {
    expect(isImageFile('script.ts')).toBe(false);
    expect(isImageFile('song.mp3')).toBe(false);
    expect(isImageFile('report.pdf')).toBe(false);
  });

  it('returns false for .bmp and .ico (not in SUPPORTED_IMAGE_EXTENSIONS)', () => {
    // Note: .bmp and .ico are classified as 'image' modality but not in
    // the original SUPPORTED_IMAGE_EXTENSIONS set for backward compatibility
    expect(isImageFile('bitmap.bmp')).toBe(false);
    expect(isImageFile('favicon.ico')).toBe(false);
  });
});
