A worker's hello can name its packaged fork's signing team and bundle identifier in `build.forkPublisher`.
A home on that fork requires the publisher and exact build commit before matching a remote worker; a worker that omits either cannot match.
An older home ignores the optional field and retains its existing version comparison.
