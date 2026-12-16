package com.tracklock.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(TrackLockPlugin.class);
        super.onCreate(savedInstanceState);
        TrackerService.start(this);
    }
}
