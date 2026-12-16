package com.tracklock.app;

import android.app.Activity;
import android.app.admin.DevicePolicyManager;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;

/**
 * QR-code setup on Android 10+ asks the app two questions during the phone's first-start wizard:
 *  - GET_PROVISIONING_MODE  → "fully managed device" (TrackLock becomes Device Owner)
 *  - ADMIN_POLICY_COMPLIANCE → apply the protections, then let the wizard continue
 */
public class ProvisioningActivity extends Activity {
    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        String action = getIntent() == null ? "" : String.valueOf(getIntent().getAction());
        Intent result = new Intent();
        if ("android.app.action.GET_PROVISIONING_MODE".equals(action) && Build.VERSION.SDK_INT >= 29) {
            result.putExtra(DevicePolicyManager.EXTRA_PROVISIONING_MODE, DevicePolicyManager.PROVISIONING_MODE_FULLY_MANAGED_DEVICE);
        } else {
            OwnerPolicy.apply(this);
        }
        setResult(RESULT_OK, result);
        finish();
    }
}
