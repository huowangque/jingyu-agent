package assistant

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
)

// FileVault stores the wrapping key outside the database. Anyone with full
// access to the service account can read it. Production can instead set an
// environment variable or point DEEPSEEK_API_KEY_FILE at a managed secret.
type FileVault struct{ aead cipher.AEAD }

func LocalVault(dir string) (*FileVault, error) {
	path := filepath.Join(dir, "model.wrap")
	key, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		key = make([]byte, 32)
		if _, err = rand.Read(key); err != nil {
			return nil, err
		}
		f, e := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if e != nil {
			return nil, e
		}
		if _, err = f.Write(key); err == nil {
			err = f.Sync()
		}
		_ = f.Close()
	}
	if err != nil {
		return nil, err
	}
	if len(key) != 32 {
		return nil, errors.New("密钥保护文件不完整")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	return &FileVault{aead}, nil
}
func (v *FileVault) Seal(data []byte) ([]byte, error) {
	return v.aead.Seal(nil, nil, data, []byte("XJ-local-key-v1")), nil
}
func (v *FileVault) Open(data []byte) ([]byte, error) {
	return v.aead.Open(nil, nil, data, []byte("XJ-local-key-v1"))
}
