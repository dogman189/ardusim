/*
 * Case-insensitive filesystem shim.
 *
 * macOS default filesystems are case-insensitive, so `#include <string.h>`
 * can resolve to Arduino's `api/String.h` when the api directory is on the
 * include path. This shim is placed on an earlier -I path and provides the
 * small set of C string/memory declarations needed by the vendored core.
 *
 * We intentionally do NOT use #include_next here: on case-insensitive
 * filesystems that would find Arduino's String.h again.
 */
#ifndef ARDUSIM_C_STRING_H_SHIM
#define ARDUSIM_C_STRING_H_SHIM

#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

void *memchr(const void *, int, size_t);
int memcmp(const void *, const void *, size_t);
void *memcpy(void *, const void *, size_t);
void *memmove(void *, const void *, size_t);
void *memset(void *, int, size_t);
char *strcat(char *, const char *);
char *strchr(const char *, int);
int strcmp(const char *, const char *);
int strcoll(const char *, const char *);
char *strcpy(char *, const char *);
size_t strcspn(const char *, const char *);
char *strerror(int);
size_t strlen(const char *);
char *strncat(char *, const char *, size_t);
int strncmp(const char *, const char *, size_t);
char *strncpy(char *, const char *, size_t);
char *strpbrk(const char *, const char *);
char *strrchr(const char *, int);
size_t strspn(const char *, const char *);
char *strstr(const char *, const char *);
char *strtok(char *, const char *);
size_t strxfrm(char *, const char *, size_t);

#ifdef __cplusplus
}
#endif

#endif /* ARDUSIM_C_STRING_H_SHIM */
