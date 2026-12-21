package secure

import (
	"bytes"
	"testing"
)

func TestSealOpenRoundTrip(t *testing.T) {
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	plaintext := []byte(`{"hello":"world"}`)
	token, err := Seal(key, "admin", 1, 1700000000, "req", plaintext)
	if err != nil {
		t.Fatal(err)
	}
	got, err := Open(key, "admin", 1, 1700000000, "req", token)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, plaintext) {
		t.Fatalf("got %s want %s", got, plaintext)
	}
}

func TestOpenRejectsWrongDirection(t *testing.T) {
	key, _ := GenerateKey()
	token, _ := Seal(key, "admin", 1, 1700000000, "req", []byte("x"))
	if _, err := Open(key, "admin", 1, 1700000000, "resp", token); err == nil {
		t.Fatal("expected failure for wrong direction")
	}
}

func TestOpenRejectsTamperedCiphertext(t *testing.T) {
	key, _ := GenerateKey()
	token, _ := Seal(key, "admin", 1, 1700000000, "req", []byte("secret"))
	raw := []byte(token)
	raw[len(raw)-2] ^= 0x01
	if _, err := Open(key, "admin", 1, 1700000000, "req", string(raw)); err == nil {
		t.Fatal("expected failure for tampered ciphertext")
	}
}

func TestDecodeKeyRejectsWrongLength(t *testing.T) {
	if _, err := DecodeKey(EncodeKey([]byte("short"))); err == nil {
		t.Fatal("expected failure for short key")
	}
}
