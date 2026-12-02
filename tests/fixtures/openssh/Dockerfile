# Disposable OpenSSH server for integration tests (Phase 3+).
# Credentials here are test fixtures for a container bound to 127.0.0.1 and
# destroyed after each run; they are not real secrets.
FROM alpine:3.20

RUN apk add --no-cache openssh-server openssh-sftp-server bash \
 && adduser -D -u 1000 -s /bin/bash tester \
 && echo 'tester:jafari-terminal-test-fixture' | chpasswd \
 && mkdir -p /home/tester/.ssh && chmod 700 /home/tester/.ssh \
 && touch /home/tester/.ssh/authorized_keys && chmod 600 /home/tester/.ssh/authorized_keys \
 && chown -R tester:tester /home/tester/.ssh

COPY sshd_config /etc/ssh/sshd_config

EXPOSE 22
# Host keys are generated per container at start, so bastion and target differ.
CMD ["sh", "-c", "ssh-keygen -A >/dev/null && exec /usr/sbin/sshd -D -e"]
